// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Sparkcord's Discord bridge on the client: which channels are linked to Discord, who is in
// them there, and the calls behind Community settings > Discord. The copying itself happens
// on the server.

import {Endpoints} from '@app/features/app/constants/Endpoints';
import {http} from '@app/features/platform/transport/RestTransport';
import {makeAutoObservable, runInAction} from 'mobx';

const LINKS_FRESH_MS = 60_000;

export interface BridgeState {
	bot: {id: string; name: string} | null;
	status: 'connecting' | 'connected' | 'error' | null;
	error: string | null;
	missing_intents: Array<'presences' | 'members' | 'content'>;
	invite_url: string | null;
	servers: Array<{
		id: string;
		name: string;
		icon_url: string | null;
		channels: Array<{id: string; name: string; category: string | null}>;
	}>;
	links: Array<{
		channel_id: string;
		discord_guild_id: string;
		discord_channel_id: string;
		error: string | null;
	}>;
}

export interface DiscordPerson {
	id: string;
	name: string;
	username: string;
	avatar_url: string;
	color: number;
	status: string;
	activity: string | null;
	bot: boolean;
	roles: Array<{name: string; color: number}>;
}

export interface DiscordPeople {
	server: string;
	total: number;
	groups: Array<{id: string; name: string; count: number; people: Array<DiscordPerson>}>;
}

export interface LinkedChannel {
	channel_id: string;
	server: string;
	channel: string;
}

class DiscordBridge {
	/** Per community: its linked channels, by Sparkcord channel. */
	private links = new Map<string, Map<string, LinkedChannel>>();
	private loadedAt = new Map<string, number>();
	people = new Map<string, DiscordPeople>();

	constructor() {
		makeAutoObservable<this, 'loadedAt'>(this, {loadedAt: false}, {autoBind: true});
	}

	/** A copy of something one of Discord's bots (Discord calls them apps) wrote. */
	isDiscordAppCopy(message: {guildId?: string; channelId: string; webhookId?: string}, isBot: boolean): boolean {
		if (!isBot || !message.webhookId) return false;
		return this.linkedChannel(message.guildId, message.channelId) !== null;
	}

	/** Messages loaded from history don't say which community they're in, so it's optional. */
	linkedChannel(guildId: string | undefined, channelId: string): LinkedChannel | null {
		if (guildId) return this.links.get(guildId)?.get(channelId) ?? null;
		for (const links of this.links.values()) {
			const link = links.get(channelId);
			if (link) return link;
		}
		return null;
	}

	async loadLinks(guildId: string, force = false): Promise<void> {
		if (!force && Date.now() - (this.loadedAt.get(guildId) ?? 0) < LINKS_FRESH_MS) return;
		this.loadedAt.set(guildId, Date.now());
		try {
			const {body} = await http.get<{channels: Array<LinkedChannel>}>(Endpoints.DISCORD_BRIDGE_CHANNELS(guildId));
			runInAction(() => {
				this.links.set(guildId, new Map(body.channels.map((link) => [link.channel_id, link])));
			});
		} catch {
			// Tried again the next time a channel is opened.
		}
	}

	async loadPeople(guildId: string, channelId: string): Promise<void> {
		try {
			const {body} = await http.get<DiscordPeople>(Endpoints.DISCORD_BRIDGE_PEOPLE(guildId, channelId));
			runInAction(() => this.people.set(channelId, body));
		} catch {
			// Keeps showing the last list.
		}
	}

	async getState(guildId: string): Promise<BridgeState> {
		return (await http.get<BridgeState>(Endpoints.DISCORD_BRIDGE(guildId))).body;
	}

	async setBot(guildId: string, token: string): Promise<BridgeState> {
		return (await http.put<BridgeState>(Endpoints.DISCORD_BRIDGE(guildId), {body: {token}})).body;
	}

	async reconnect(guildId: string): Promise<void> {
		await http.post(Endpoints.DISCORD_BRIDGE_RECONNECT(guildId));
	}

	async removeBot(guildId: string): Promise<void> {
		await http.delete(Endpoints.DISCORD_BRIDGE(guildId));
		await this.loadLinks(guildId, true);
	}

	async link(
		guildId: string,
		target: {discordGuildId: string; discordChannelId: string; channelId: string | null},
	): Promise<BridgeState> {
		const {body} = await http.post<BridgeState>(Endpoints.DISCORD_BRIDGE_LINKS(guildId), {
			body: {
				discord_guild_id: target.discordGuildId,
				discord_channel_id: target.discordChannelId,
				channel_id: target.channelId,
			},
		});
		void this.loadLinks(guildId, true);
		return body;
	}

	async unlink(guildId: string, channelId: string): Promise<BridgeState> {
		const {body} = await http.delete<BridgeState>(Endpoints.DISCORD_BRIDGE_LINK(guildId, channelId));
		void this.loadLinks(guildId, true);
		return body;
	}
}

export default new DiscordBridge();
