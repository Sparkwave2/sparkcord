// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Sparkcord's Discord bridge: one bot's connection to Discord. Keeps itself connected and
// keeps track of the servers the bot is in (channels, roles, people and who is online).

import type {
	DiscordChannel,
	DiscordEmoji,
	DiscordGuild,
	DiscordMember,
	DiscordRole,
	DiscordUser,
} from '@app/api/discord_bridge/DiscordTypes';
import {Logger} from '@app/api/Logger';

const API = 'https://discord.com/api/v10';

const Intents = {GUILDS: 1 << 0, MEMBERS: 1 << 1, EMOJIS: 1 << 3, PRESENCES: 1 << 8, MESSAGES: 1 << 9, REACTIONS: 1 << 10, CONTENT: 1 << 15, POLLS: 1 << 24};
/** Application flags: each intent has one for verified and one for small bots. */
const INTENT_FLAGS = {
	presences: (1 << 12) | (1 << 13),
	members: (1 << 14) | (1 << 15),
	content: (1 << 18) | (1 << 19),
} as const;

export type BotIntent = keyof typeof INTENT_FLAGS;
export type ConnectionStatus = 'connecting' | 'connected' | 'error';

export class DiscordApiError extends Error {
	constructor(
		readonly status: number,
		readonly code: number | null,
		message: string,
	) {
		super(message);
		this.name = 'DiscordApiError';
	}
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms).unref());

export async function discordRequest<T>(
	method: string,
	path: string,
	{token, body, files}: {token?: string; body?: unknown; files?: Array<{name: string; bytes: Uint8Array}>} = {},
): Promise<T> {
	for (let attempt = 0; attempt < 5; attempt += 1) {
		let payload: string | FormData | undefined;
		const headers: Record<string, string> = {'user-agent': 'DiscordBot (https://github.com/Sparkwave2/sparkcord, 1.0)'};
		if (token) headers['authorization'] = `Bot ${token}`;
		if (files && files.length > 0) {
			payload = new FormData();
			payload.set('payload_json', JSON.stringify(body ?? {}));
			for (const [index, file] of files.entries()) {
				payload.set(`files[${index}]`, new Blob([new Uint8Array(file.bytes)]), file.name);
			}
		} else if (body !== undefined) {
			payload = JSON.stringify(body);
			headers['content-type'] = 'application/json';
		}
		const response = await fetch(`${API}${path}`, {method, headers, body: payload, signal: AbortSignal.timeout(60_000)});
		if (response.status === 429) {
			const info = (await response.json().catch(() => ({}))) as {retry_after?: number};
			await sleep(Math.min(60_000, Math.ceil((Number(info.retry_after) || 1) * 1000) + 100));
			continue;
		}
		if (response.status >= 500 && attempt < 4) {
			await sleep(1000 * 2 ** attempt);
			continue;
		}
		if (response.status === 204) return undefined as T;
		const text = await response.text();
		if (!response.ok) {
			let error: {code?: number; message?: string} = {};
			try {
				error = JSON.parse(text);
			} catch {}
			throw new DiscordApiError(response.status, error.code ?? null, error.message ?? `HTTP ${response.status}`);
		}
		return (text ? JSON.parse(text) : undefined) as T;
	}
	throw new DiscordApiError(429, null, 'Discord kept refusing the request (rate limited)');
}

/** Who a token belongs to, and which privileged intents are switched on for it. */
export async function inspectToken(token: string): Promise<{bot: DiscordUser; missing: Array<BotIntent>}> {
	const [bot, application] = await Promise.all([
		discordRequest<DiscordUser>('GET', '/users/@me', {token}),
		discordRequest<{flags?: number}>('GET', '/applications/@me', {token}),
	]);
	const flags = application.flags ?? 0;
	const missing = (Object.keys(INTENT_FLAGS) as Array<BotIntent>).filter((intent) => !(flags & INTENT_FLAGS[intent]));
	return {bot, missing};
}

interface RawGuild {
	id: string;
	name: string;
	icon?: string | null;
	owner_id: string;
	roles?: Array<DiscordRole>;
	channels?: Array<DiscordChannel>;
	emojis?: Array<DiscordEmoji>;
	members?: Array<DiscordMember>;
	presences?: Array<RawPresence>;
	unavailable?: boolean;
}

interface RawPresence {
	user: {id: string};
	status: string;
	activities?: Array<{type: number; name: string; state?: string}>;
}

const ACTIVITY_VERBS = ['Playing', 'Streaming', 'Listening to', 'Watching', '', 'Competing in'];

function readActivity(presence: RawPresence): string | null {
	const activity = presence.activities?.find((entry) => entry.type === 4 && entry.state) ?? presence.activities?.[0];
	if (!activity) return null;
	if (activity.type === 4) return activity.state ?? null;
	return `${ACTIVITY_VERBS[activity.type] ?? ''} ${activity.name}`.trim().slice(0, 128);
}

/** Keeps only what the bridge uses: big servers have many members. */
function slimMember(member: DiscordMember): DiscordMember {
	const {id, username, global_name, avatar, bot} = member.user;
	return {
		user: {id, username, global_name, avatar, bot},
		nick: member.nick,
		avatar: member.avatar,
		roles: member.roles,
	};
}

export class DiscordConnection {
	status: ConnectionStatus = 'connecting';
	error: string | null = null;
	missing: Array<BotIntent> = [];
	readonly guilds = new Map<string, DiscordGuild>();
	private socket: WebSocket | null = null;
	private heartbeat: NodeJS.Timeout | null = null;
	private retry: NodeJS.Timeout | null = null;
	private sequence: number | null = null;
	private sessionId: string | null = null;
	private resumeUrl: string | null = null;
	private acknowledged = true;
	private attempts = 0;
	private stopped = false;

	constructor(
		readonly token: string,
		private readonly onEvent: (type: string, data: unknown) => void,
	) {}

	start(): void {
		void this.open();
	}

	stop(): void {
		this.stopped = true;
		this.drop();
	}

	/** Connects from scratch, to pick up intents that were just switched on. */
	restart(): void {
		this.drop();
		this.attempts = 0;
		this.forget();
		void this.open();
	}

	private drop(): void {
		if (this.heartbeat) clearInterval(this.heartbeat);
		if (this.retry) clearTimeout(this.retry);
		this.heartbeat = null;
		this.retry = null;
		const socket = this.socket;
		this.socket = null;
		try {
			// 4000 keeps the session, so a reconnect can pick up what was missed.
			socket?.close(this.stopped ? 1000 : 4000);
		} catch {}
	}

	private forget(): void {
		this.sessionId = null;
		this.sequence = null;
		this.resumeUrl = null;
	}

	private reconnect(resume: boolean): void {
		if (this.stopped) return;
		this.drop();
		if (!resume) this.forget();
		this.status = 'connecting';
		this.attempts += 1;
		const delay = Math.min(120_000, 1000 * 2 ** Math.min(this.attempts, 7)) * (0.8 + Math.random() * 0.4);
		this.retry = setTimeout(() => void this.open(), delay);
		this.retry.unref();
	}

	private fail(message: string): void {
		this.drop();
		this.forget();
		this.status = 'error';
		this.error = message;
	}

	private send(payload: unknown): void {
		if (this.socket?.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify(payload));
	}

	private async open(): Promise<void> {
		this.status = 'connecting';
		let url = this.resumeUrl;
		try {
			if (!url) {
				const [{missing}, gateway] = await Promise.all([
					inspectToken(this.token),
					discordRequest<{url: string}>('GET', '/gateway/bot', {token: this.token}),
				]);
				this.missing = missing;
				url = gateway.url;
			}
		} catch (error) {
			if (this.stopped) return;
			if (error instanceof DiscordApiError && error.status === 401) {
				this.fail('Discord no longer accepts the bot token.');
				return;
			}
			Logger.warn({error}, '[bridge] could not reach Discord');
			this.reconnect(false);
			return;
		}
		if (this.stopped || this.socket) return;
		const socket = new WebSocket(`${url.replace(/\/+$/, '')}/?v=10&encoding=json`);
		this.socket = socket;
		socket.addEventListener('message', (event) => {
			if (this.socket !== socket) return;
			try {
				this.handlePayload(JSON.parse(String(event.data)));
			} catch (error) {
				Logger.warn({error}, '[bridge] could not handle a Discord event');
			}
		});
		socket.addEventListener('close', (event) => {
			if (this.socket !== socket) return;
			if (event.code === 4004) this.fail('Discord no longer accepts the bot token.');
			else if (event.code === 4013 || event.code === 4014) {
				this.fail('Discord refused the bot. Check that Message Content Intent is on for it in the Developer Portal.');
			} else this.reconnect(![4007, 4009].includes(event.code));
		});
		socket.addEventListener('error', () => undefined);
	}

	private identify(): void {
		let intents = Intents.GUILDS | Intents.EMOJIS | Intents.MESSAGES | Intents.REACTIONS | Intents.POLLS;
		if (!this.missing.includes('content')) intents |= Intents.CONTENT;
		if (!this.missing.includes('members')) intents |= Intents.MEMBERS;
		if (!this.missing.includes('presences')) intents |= Intents.PRESENCES;
		this.send({
			op: 2,
			d: {
				token: this.token,
				intents,
				large_threshold: 250,
				properties: {os: process.platform, browser: 'sparkcord', device: 'sparkcord'},
			},
		});
	}

	private handlePayload({op, d, s, t}: {op: number; d: any; s: number | null; t: string | null}): void {
		if (typeof s === 'number') this.sequence = s;
		switch (op) {
			case 0:
				this.handleDispatch(t ?? '', d);
				return;
			case 1:
				this.send({op: 1, d: this.sequence});
				return;
			case 7:
				this.reconnect(true);
				return;
			case 9:
				this.reconnect(d === true);
				return;
			case 10: {
				this.acknowledged = true;
				if (this.heartbeat) clearInterval(this.heartbeat);
				this.heartbeat = setInterval(() => {
					if (!this.acknowledged) {
						this.reconnect(true);
						return;
					}
					this.acknowledged = false;
					this.send({op: 1, d: this.sequence});
				}, d.heartbeat_interval);
				if (this.sessionId) {
					this.send({op: 6, d: {token: this.token, session_id: this.sessionId, seq: this.sequence}});
				} else this.identify();
				return;
			}
			case 11:
				this.acknowledged = true;
		}
	}

	private connected(): void {
		this.status = 'connected';
		this.error = null;
		this.attempts = 0;
	}

	private handleDispatch(type: string, data: any): void {
		const guild = data?.guild_id ? this.guilds.get(data.guild_id) : undefined;
		switch (type) {
			case 'READY': {
				this.connected();
				this.sessionId = data.session_id;
				this.resumeUrl = data.resume_gateway_url ?? null;
				const present = new Set((data.guilds ?? []).map((entry: {id: string}) => entry.id));
				for (const id of this.guilds.keys()) if (!present.has(id)) this.guilds.delete(id);
				return;
			}
			case 'RESUMED':
				this.connected();
				return;
			case 'GUILD_CREATE':
				this.addGuild(data);
				return;
			case 'GUILD_UPDATE': {
				const known = this.guilds.get(data.id);
				if (!known) return;
				known.name = data.name;
				known.icon = data.icon ?? null;
				known.ownerId = data.owner_id;
				return;
			}
			case 'GUILD_DELETE':
				// Unavailable means an outage on Discord's side, not that the bot was removed.
				if (!data.unavailable) this.guilds.delete(data.id);
				return;
			case 'CHANNEL_CREATE':
			case 'CHANNEL_UPDATE':
				guild?.channels.set(data.id, data);
				return;
			case 'CHANNEL_DELETE':
				guild?.channels.delete(data.id);
				break;
			case 'GUILD_ROLE_CREATE':
			case 'GUILD_ROLE_UPDATE':
				guild?.roles.set(data.role.id, data.role);
				return;
			case 'GUILD_ROLE_DELETE':
				guild?.roles.delete(data.role_id);
				return;
			case 'GUILD_EMOJIS_UPDATE':
				if (guild) guild.emojis = data.emojis ?? [];
				return;
			case 'GUILD_MEMBER_ADD':
			case 'GUILD_MEMBER_UPDATE':
				guild?.members.set(data.user.id, slimMember(data));
				return;
			case 'GUILD_MEMBER_REMOVE':
				guild?.members.delete(data.user.id);
				guild?.presences.delete(data.user.id);
				return;
			case 'GUILD_MEMBERS_CHUNK':
				for (const member of data.members ?? []) guild?.members.set(member.user.id, slimMember(member));
				for (const presence of data.presences ?? []) this.setPresence(guild, presence);
				return;
			case 'PRESENCE_UPDATE':
				this.setPresence(guild, data);
				return;
		}
		this.onEvent(type, data);
	}

	private setPresence(guild: DiscordGuild | undefined, presence: RawPresence): void {
		if (presence.status === 'offline') guild?.presences.delete(presence.user.id);
		else guild?.presences.set(presence.user.id, {status: presence.status, activity: readActivity(presence)});
	}

	private addGuild(raw: RawGuild): void {
		if (raw.unavailable) return;
		const guild: DiscordGuild = {
			id: raw.id,
			name: raw.name,
			icon: raw.icon ?? null,
			ownerId: raw.owner_id,
			roles: new Map((raw.roles ?? []).map((role) => [role.id, role])),
			channels: new Map((raw.channels ?? []).map((channel) => [channel.id, channel])),
			emojis: raw.emojis ?? [],
			members: new Map((raw.members ?? []).map((member) => [member.user.id, slimMember(member)])),
			presences: new Map(),
		};
		this.guilds.set(raw.id, guild);
		for (const presence of raw.presences ?? []) this.setPresence(guild, presence);
		if (!this.missing.includes('members')) {
			this.send({
				op: 8,
				d: {guild_id: raw.id, query: '', limit: 0, presences: !this.missing.includes('presences')},
			});
		}
	}
}
