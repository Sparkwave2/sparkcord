// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Sparkcord's Discord bridge. A community can link its channels to channels on Discord
// servers its bot is in: what is said in one shows up in the other, with the sender's name
// and picture. Runs inside the API, so it works whenever the server does.

import {Readable} from 'node:stream';
import {
	createChannelID,
	createEmojiID,
	createGuildID,
	createMessageID,
	createUserID,
	createWebhookID,
	createWebhookToken,
	type GuildID,
} from '@app/api/BrandedTypes';
import {Config} from '@app/api/Config';
import {makeAttachmentCdnKey} from '@app/api/channel/services/message/MessageHelpers';
import {
	contentHash,
	DISCORD_MAX_CONTENT,
	discordAvatarUrl,
	discordEmbeds,
	discordToSparkcord,
	discordUserName,
	type SparkcordMessage,
	sparkcordToDiscord,
	sparkcordUserName,
	splitContent,
	webhookName,
} from '@app/api/discord_bridge/BridgeFormat';
import {
	type BridgeConfig,
	type BridgeLink,
	deleteConfig,
	deleteMirror,
	loadConfigs,
	mirrorOfDiscord,
	mirrorOfSparkcord,
	saveConfig,
	saveMirror,
	botMessages,
	markBotMessage,
} from '@app/api/discord_bridge/BridgeStore';
import {setBridgeListener, setBridgeWebhooks} from '@app/api/discord_bridge/BridgeTap';
import {DiscordApiError, DiscordConnection, discordRequest} from '@app/api/discord_bridge/DiscordConnection';
import type {DiscordAttachment, DiscordGuild, DiscordMessage} from '@app/api/discord_bridge/DiscordTypes';
import {Logger} from '@app/api/Logger';
import {createRequestCache} from '@app/api/middleware/RequestCacheMiddleware';
import {getMediaService, getSnowflakeService} from '@app/api/middleware/ServiceRegistry';
import {type WebhookExecuteMessageData, WebhookService} from '@app/api/webhook/WebhookService';
import {getWorkerDependencies} from '@app/api/worker/WorkerContext';
import {DELETED_USER_ID} from '@fluxer/constants/src/UserConstants';
import {UnknownWebhookError} from '@fluxer/errors/src/domains/webhook/UnknownWebhookError';
import {WebhookMessageRequest} from '@fluxer/schema/src/domains/webhook/WebhookRequestSchemas';

/** Discord's limit for what a webhook may upload in one message. */
const DISCORD_MAX_UPLOAD = 10 * 1024 * 1024;
const SPARKCORD_MAX_UPLOAD = 25 * 1024 * 1024;
const DISCORD_FILE_HOSTS = new Set(['cdn.discordapp.com', 'media.discordapp.net']);
/** Ordinary messages, replies and command answers. Not joins, pins, boosts and the like. */
const DISCORD_MIRRORED_TYPES = new Set([0, 19, 20, 23]);
const SPARKCORD_MIRRORED_TYPES = new Set([0, 19]);
const UNKNOWN_DISCORD_WEBHOOK = 10015;

interface ActiveLink {
	config: BridgeConfig;
	link: BridgeLink;
	/** One message at a time, so order is kept and an edit can't overtake its message. */
	queue: Promise<void>;
	error: string | null;
}

class DiscordBridge {
	private readonly configs = new Map<string, BridgeConfig>();
	private readonly connections = new Map<string, DiscordConnection>();
	private readonly bySparkcord = new Map<string, ActiveLink>();
	private readonly byDiscord = new Map<string, Set<ActiveLink>>();
	private webhookService: WebhookService | null = null;

	private get webhooks(): WebhookService {
		if (!this.webhookService) throw new Error('The Discord bridge has not started');
		return this.webhookService;
	}

	get started(): boolean {
		return this.webhookService !== null;
	}

	async start(): Promise<void> {
		const deps = getWorkerDependencies();
		this.webhookService = new WebhookService(
			deps.webhookRepository,
			deps.guildService,
			deps.channelService,
			deps.channelRepository,
			deps.cacheService,
			deps.gatewayService,
			deps.avatarService,
			getMediaService(),
			getSnowflakeService(),
			deps.guildAuditLogService,
			deps.limitConfigService,
			() => {
				throw new Error('The Discord bridge does not use threads');
			},
		);
		setBridgeWebhooks((id) => this.isBridgeWebhook(id));
		setBridgeListener(
			(guildId, event, data) => this.handleSparkcord(guildId, event, data),
			(messages) => this.markAuthors(messages),
		);
		for (const config of await loadConfigs()) this.activate(config);
		Logger.info({communities: this.configs.size}, '[bridge] Discord bridge started');
	}

	stop(): void {
		setBridgeListener(null);
		setBridgeWebhooks(() => false);
		for (const connection of this.connections.values()) connection.stop();
		this.connections.clear();
	}

	// ---- Settings ----

	config(guildId: string): BridgeConfig | null {
		return this.configs.get(guildId) ?? null;
	}

	connection(guildId: string): DiscordConnection | null {
		const config = this.configs.get(guildId);
		return config ? (this.connections.get(config.token) ?? null) : null;
	}

	linkError(channelId: string): string | null {
		return this.bySparkcord.get(channelId)?.error ?? null;
	}

	async setBot(guildId: string, bot: {token: string; id: string; name: string}): Promise<void> {
		const previous = this.configs.get(guildId);
		const config: BridgeConfig = {
			guildId,
			categories: previous?.categories ?? {},
			links: previous?.links ?? [],
			token: bot.token,
			botId: bot.id,
			botName: bot.name,
		};
		await saveConfig(config);
		if (previous) this.deactivate(previous);
		this.activate(config);
	}

	/** Reconnects, so that settings just changed in the Developer Portal count. */
	restart(guildId: string): void {
		this.connection(guildId)?.restart();
	}

	async remove(guildId: string): Promise<void> {
		const config = this.configs.get(guildId);
		if (!config) return;
		for (const link of [...config.links]) await this.removeLink(guildId, link.channelId);
		this.deactivate(config);
		await deleteConfig(guildId);
	}

	async addLink(guildId: string, link: BridgeLink): Promise<void> {
		const config = this.configs.get(guildId);
		if (!config) throw new Error('The bridge is not set up');
		config.links.push(link);
		await saveConfig(config);
		this.activateLink(config, link);
	}

	async saveCategory(guildId: string, discordGuildId: string, categoryId: string): Promise<void> {
		const config = this.configs.get(guildId);
		if (!config) return;
		config.categories[discordGuildId] = categoryId;
		await saveConfig(config);
	}

	async removeLink(guildId: string, channelId: string): Promise<void> {
		const config = this.configs.get(guildId);
		const link = config?.links.find((candidate) => candidate.channelId === channelId);
		if (!config || !link) return;
		config.links = config.links.filter((candidate) => candidate !== link);
		this.deactivateLink(link);
		await saveConfig(config);
		await Promise.allSettled([
			discordRequest('DELETE', `/webhooks/${link.discordWebhookId}/${link.discordWebhookToken}`),
			this.webhooks.deleteWebhookByToken({
				webhookId: createWebhookID(BigInt(link.webhookId)),
				token: createWebhookToken(link.webhookToken),
			}),
		]);
	}

	private activate(config: BridgeConfig): void {
		this.configs.set(config.guildId, config);
		for (const link of config.links) this.activateLink(config, link);
		if (this.connections.has(config.token)) return;
		const connection = new DiscordConnection(config.token, (type, data) =>
			this.handleDiscord(config.token, type, data),
		);
		this.connections.set(config.token, connection);
		connection.start();
	}

	private deactivate(config: BridgeConfig): void {
		this.configs.delete(config.guildId);
		for (const link of config.links) this.deactivateLink(link);
		for (const other of this.configs.values()) if (other.token === config.token) return;
		this.connections.get(config.token)?.stop();
		this.connections.delete(config.token);
	}

	private activateLink(config: BridgeConfig, link: BridgeLink): void {
		const active: ActiveLink = {config, link, queue: Promise.resolve(), error: null};
		this.bySparkcord.set(link.channelId, active);
		const others = this.byDiscord.get(link.discordChannelId) ?? new Set();
		others.add(active);
		this.byDiscord.set(link.discordChannelId, others);
	}

	private deactivateLink(link: BridgeLink): void {
		const active = this.bySparkcord.get(link.channelId);
		this.bySparkcord.delete(link.channelId);
		const others = this.byDiscord.get(link.discordChannelId);
		if (active) others?.delete(active);
		if (others?.size === 0) this.byDiscord.delete(link.discordChannelId);
	}

	private enqueue(active: ActiveLink, task: () => Promise<void>): void {
		active.queue = active.queue.then(task).then(
			() => {
				active.error = null;
			},
			(error) => {
				const webhookGone =
					error instanceof UnknownWebhookError ||
					(error instanceof DiscordApiError && error.code === UNKNOWN_DISCORD_WEBHOOK);
				active.error = webhookGone
					? 'webhook_deleted'
					: error instanceof DiscordApiError
						? `Discord: ${error.message}`
						: 'copy_failed';
				Logger.warn({error, channelId: active.link.channelId}, '[bridge] a message was not copied');
			},
		);
	}

	private unlinkDeleted(guildId: string, channelId: string): void {
		void this.removeLink(guildId, channelId).catch((error) =>
			Logger.warn({error}, '[bridge] could not unlink a deleted channel'),
		);
	}

	// ---- Discord to Sparkcord ----

	// biome-ignore lint/suspicious/noExplicitAny: Discord's events come in many shapes.
	private handleDiscord(token: string, type: string, data: any): void {
		const links = this.byDiscord.get(type === 'CHANNEL_DELETE' ? data?.id : data?.channel_id);
		for (const active of [...(links ?? [])]) {
			// Two bots can be in the same channel; each link listens to its own.
			if (active.config.token !== token) continue;
			const {link, config} = active;
			switch (type) {
				case 'MESSAGE_CREATE':
					if (data.webhook_id !== link.discordWebhookId && DISCORD_MIRRORED_TYPES.has(data.type ?? 0)) {
						this.enqueue(active, () => this.copyToSparkcord(active, data));
					}
					break;
				case 'MESSAGE_UPDATE':
					if (data.webhook_id !== link.discordWebhookId) {
						this.enqueue(active, () => this.editOnSparkcord(active, data));
					}
					break;
				case 'MESSAGE_DELETE':
					this.enqueue(active, () => this.deleteOnSparkcord(link, data.id));
					break;
				case 'MESSAGE_DELETE_BULK':
					this.enqueue(active, async () => {
						for (const id of data.ids ?? []) await this.deleteOnSparkcord(link, id);
					});
					break;
				case 'CHANNEL_DELETE':
					this.unlinkDeleted(config.guildId, link.channelId);
			}
		}
	}

	private discordGuild({config, link}: ActiveLink): DiscordGuild | undefined {
		return this.connections.get(config.token)?.guilds.get(link.discordGuildId);
	}

	private async convertFromDiscord(active: ActiveLink, message: DiscordMessage) {
		const repliedTo = message.type === 19 ? (message.message_reference?.message_id ?? null) : null;
		const mirror = repliedTo ? await mirrorOfDiscord(active.link.channelId, repliedTo) : null;
		const context = {
			guild: this.discordGuild(active),
			linkedChannel: (id: string) =>
				active.config.links.find((link) => link.discordChannelId === id)?.channelId ?? null,
			hasReply: mirror !== null,
		};
		return {
			content: discordToSparkcord(message, context),
			embeds: message.author?.bot || message.webhook_id ? discordEmbeds(message, context) : [],
			replyTo: mirror?.ids[0] ?? null,
		};
	}

	/** Bridge webhook ids, and the ones sending a bot's message right now. */
	private readonly sendingAsBot = new Set<string>();

	private isBridgeWebhook(id: unknown): id is string {
		if (typeof id !== 'string') return false;
		for (const active of this.bySparkcord.values()) if (active.link.webhookId === id) return true;
		return false;
	}

	/** Copies of what people wrote on Discord aren't shown as bots; Discord's bots stay bots. */
	private async markAuthors<T>(messages: Array<T>): Promise<Array<T>> {
		type Shape = {id?: string; webhook_id?: string; author?: {bot?: boolean}; referenced_message?: Shape | null};
		const copies = (messages as Array<Shape>).flatMap((message) => [message, message?.referenced_message ?? null]);
		const ids = copies.filter((copy) => copy?.id && this.isBridgeWebhook(copy.webhook_id)).map((copy) => copy!.id!);
		if (ids.length === 0) return messages;
		const bots = await botMessages(ids);
		const fix = (copy: Shape | null | undefined): Shape | null | undefined => {
			if (!copy?.id || !copy.author || !this.isBridgeWebhook(copy.webhook_id)) return copy;
			const bot = bots.has(copy.id) || this.sendingAsBot.has(copy.webhook_id!);
			return {...copy, author: {...copy.author, bot: bot || undefined}};
		};
		return (messages as Array<Shape>).map((message) => {
			const fixed = fix(message);
			return (fixed?.referenced_message ? {...fixed, referenced_message: fix(fixed.referenced_message)} : fixed) as T;
		});
	}

	private async copyToSparkcord(active: ActiveLink, message: DiscordMessage): Promise<void> {
		const {link} = active;
		const {content: text, embeds, replyTo} = await this.convertFromDiscord(active, message);
		const {attachments, leftOver} = await this.takeFiles(link, message.attachments ?? []);
		const content = [text, ...leftOver].filter(Boolean).join('\n');
		if (!content && attachments.length === 0 && embeds.length === 0) return;
		const send = (body: {content: string; embeds?: unknown; message_reference?: unknown}, files: typeof attachments) => {
			const {attachments: _none, ...data} = WebhookMessageRequest.parse({...body, content: body.content || undefined});
			return this.webhooks.executeWebhook({
				webhookId: createWebhookID(BigInt(link.webhookId)),
				token: createWebhookToken(link.webhookToken),
				requestCache: createRequestCache(),
				data: {
					...data,
					attachments: files.length > 0 ? files : undefined,
					username: discordUserName(message.author, message.member?.nick),
					avatar_url: discordAvatarUrl(message.author, link.discordGuildId, message.member?.avatar),
				},
			});
		};
		let sent: {id: bigint};
		// Messages of a link go out one at a time, so this covers just this one.
		const isBot = Boolean(message.author?.bot);
		if (isBot) this.sendingAsBot.add(link.webhookId);
		try {
			sent = await send(
				{
					content,
					embeds: embeds.length > 0 ? embeds : undefined,
					message_reference: replyTo ? {message_id: replyTo} : undefined,
				},
				attachments,
			);
		} catch (error) {
			const plain = [text, ...(message.attachments ?? []).map((file) => file.url)].filter(Boolean).join('\n');
			const hadExtras = embeds.length > 0 || replyTo !== null || attachments.length > 0;
			if (error instanceof UnknownWebhookError || !hadExtras || !plain) throw error;
			// An embed or file Sparkcord doesn't take, or the message replied to is gone here.
			Logger.warn({error, channelId: link.channelId}, '[bridge] sending a message again as plain text');
			sent = await send({content: plain}, []);
		} finally {
			this.sendingAsBot.delete(link.webhookId);
		}
		if (isBot) await markBotMessage(sent.id.toString());
		await saveMirror({
			channelId: link.channelId,
			from: 'discord',
			discordIds: [message.id],
			sparkcordId: sent.id.toString(),
			hash: contentHash(text),
		});
	}

	/** Copies files over. Ones that are too big, or fail, are linked instead. */
	private async takeFiles(link: BridgeLink, files: Array<DiscordAttachment>) {
		if (files.length === 0) return {attachments: [], leftOver: []};
		const {channelService, userRepository} = getWorkerDependencies();
		const uploads = channelService.attachments;
		// Files of a webhook belong to the person who made it, as with any other webhook.
		const {creatorId} = await this.webhooks.getWebhookByToken({
			webhookId: createWebhookID(BigInt(link.webhookId)),
			token: createWebhookToken(link.webhookToken),
		});
		const creator = creatorId ? await userRepository.findUnique(creatorId) : null;
		const owner = creator?.id ?? createUserID(DELETED_USER_ID);
		const attachments: NonNullable<WebhookExecuteMessageData['attachments']> = [];
		const leftOver: Array<string> = [];
		let total = 0;
		for (const file of files) {
			const {hostname, protocol} = new URL(file.url);
			const fits = attachments.length < 10 && total + file.size <= SPARKCORD_MAX_UPLOAD;
			if (!fits || protocol !== 'https:' || !DISCORD_FILE_HOSTS.has(hostname)) {
				leftOver.push(file.url);
				continue;
			}
			total += file.size;
			try {
				const response = await fetch(file.url, {signal: AbortSignal.timeout(60_000), redirect: 'error'});
				if (!response.ok) throw new Error(`HTTP ${response.status}`);
				const bytes = Buffer.from(await response.arrayBuffer());
				const uploadKey = await uploads.storeFormDataFile({
					body: Readable.from([bytes]),
					filename: file.filename,
					holder: {sender: `discord-bridge:${link.channelId}`, clientIp: '127.0.0.1'},
				});
				const index = attachments.length;
				const [uploaded] = await uploads.uploadFormDataAttachments({
					userId: owner,
					channelId: createChannelID(BigInt(link.channelId)),
					clientIp: '127.0.0.1',
					files: [{index, uploadKey, size: bytes.length}],
					attachmentMetadata: [{id: index, filename: file.filename}],
				});
				(attachments as Array<unknown>).push({...uploaded, description: file.description ?? undefined});
			} catch (error) {
				Logger.warn({error}, '[bridge] could not copy a file from Discord');
				leftOver.push(file.url);
			}
		}
		return {attachments, leftOver};
	}

	private async editOnSparkcord(active: ActiveLink, message: DiscordMessage): Promise<void> {
		// Discord also sends updates when it adds a link preview.
		if (typeof message.content !== 'string') return;
		const {link} = active;
		const mirror = await mirrorOfDiscord(link.channelId, message.id);
		if (mirror?.from !== 'discord') return;
		const sparkcordId = mirror.ids[0]!;
		const {content, embeds} = await this.convertFromDiscord(active, message);
		const hash = contentHash(content);
		if ((!content && embeds.length === 0) || (hash === mirror.hash && embeds.length === 0)) return;
		const parsed = WebhookMessageRequest.parse({content: content || undefined, embeds});
		await this.webhooks.editWebhookMessage({
			webhookId: createWebhookID(BigInt(link.webhookId)),
			token: createWebhookToken(link.webhookToken),
			messageId: createMessageID(BigInt(sparkcordId)),
			data: {content, ...(embeds.length > 0 ? {embeds: parsed.embeds} : {})},
			requestCache: createRequestCache(),
		});
		await saveMirror({channelId: link.channelId, from: 'discord', discordIds: [message.id], sparkcordId, hash});
	}

	private async deleteOnSparkcord(link: BridgeLink, messageId: string): Promise<void> {
		const mirror = await mirrorOfDiscord(link.channelId, messageId);
		// What was written on Sparkcord stays there when Discord's moderators remove the copy.
		if (mirror?.from !== 'discord') return;
		const sparkcordId = mirror.ids[0]!;
		// Forgotten first, so the deletion doesn't come back around.
		await deleteMirror(link.channelId, [messageId], sparkcordId);
		await this.webhooks.deleteWebhookMessage({
			webhookId: createWebhookID(BigInt(link.webhookId)),
			token: createWebhookToken(link.webhookToken),
			messageId: createMessageID(BigInt(sparkcordId)),
			requestCache: createRequestCache(),
		});
	}

	// ---- Sparkcord to Discord ----

	// biome-ignore lint/suspicious/noExplicitAny: the gateway's events come in many shapes.
	private handleSparkcord(guildId: GuildID, event: string, data: any): void {
		const active = this.bySparkcord.get(event === 'CHANNEL_DELETE' ? data?.id : data?.channel_id);
		if (!active || active.config.guildId !== guildId.toString()) return;
		const {link} = active;
		switch (event) {
			case 'MESSAGE_CREATE':
				if (data.webhook_id !== link.webhookId && SPARKCORD_MIRRORED_TYPES.has(data.type ?? 0)) {
					this.enqueue(active, () => this.copyToDiscord(active, data));
				}
				return;
			case 'MESSAGE_UPDATE':
				if (data.webhook_id !== link.webhookId) this.enqueue(active, () => this.editOnDiscord(active, data));
				return;
			case 'MESSAGE_DELETE':
				this.enqueue(active, () => this.deleteOnDiscord(link, data.id));
				return;
			case 'MESSAGE_REACTION_ADD':
			case 'MESSAGE_REACTION_REMOVE':
				this.enqueue(active, () => this.reactOnDiscord(active, data, event === 'MESSAGE_REACTION_ADD'));
				return;
			case 'MESSAGE_DELETE_BULK':
				this.enqueue(active, async () => {
					for (const id of data.ids ?? []) await this.deleteOnDiscord(link, id);
				});
				return;
			case 'CHANNEL_DELETE':
				this.unlinkDeleted(guildId.toString(), link.channelId);
		}
	}

	/**
	 * The bot puts a reaction made here on the Discord copy, and takes it away once nobody here
	 * has it. Discord counts the bot once, however many people here reacted.
	 */
	private async reactOnDiscord(
		active: ActiveLink,
		data: {message_id: string; emoji?: {id?: string | null; name?: string | null}},
		add: boolean,
	): Promise<void> {
		const {config, link} = active;
		const mirror = await mirrorOfSparkcord(data.message_id);
		const target = mirror?.ids.at(-1);
		const emoji = data.emoji;
		if (!target || !emoji?.name) return;
		let code: string | null = emoji.name;
		if (emoji.id) {
			const same = this.discordGuild(active)?.emojis.find((other) => other.name === emoji.name);
			code = same ? `${same.name}:${same.id}` : null;
		}
		if (!code) return;
		if (!add) {
			const left = await getWorkerDependencies().channelRepository.messageInteractions.countReactionUsers(
				createChannelID(BigInt(link.channelId)),
				createMessageID(BigInt(data.message_id)),
				emoji.id ? {id: createEmojiID(BigInt(emoji.id))} : {name: emoji.name},
			);
			if (left) return;
		}
		await discordRequest(
			add ? 'PUT' : 'DELETE',
			`/channels/${link.discordChannelId}/messages/${target}/reactions/${encodeURIComponent(code)}/@me`,
			{token: config.token},
		).catch((error) => {
			if (!(error instanceof DiscordApiError) || error.status !== 404) throw error;
		});
	}

	private async convertFromSparkcord(active: ActiveLink, message: SparkcordMessage) {
		const {config, link} = active;
		const repliedTo = message.referenced_message?.id;
		const mirror = repliedTo ? await mirrorOfSparkcord(repliedTo) : null;
		return sparkcordToDiscord(message, {
			guild: this.discordGuild(active),
			linkedChannel: (id) =>
				config.links.find((other) => other.channelId === id && other.discordGuildId === link.discordGuildId)
					?.discordChannelId ?? null,
			replyLink: mirror
				? `https://discord.com/channels/${link.discordGuildId}/${link.discordChannelId}/${mirror.ids[0]}`
				: null,
				media: Config.endpoints.media,
		});
	}

	private async senderName(active: ActiveLink, message: SparkcordMessage): Promise<string> {
		if (message.proxy || message.webhook_id) return message.proxy?.name ?? message.author.username;
		const member = await getWorkerDependencies().guildRepository.getMember(
			createGuildID(BigInt(active.config.guildId)),
			createUserID(BigInt(message.author.id)),
		);
		return sparkcordUserName(message.author, member?.nickname);
	}

	private async copyToDiscord(active: ActiveLink, message: SparkcordMessage): Promise<void> {
		const {link} = active;
		const converted = await this.convertFromSparkcord(active, message);
		const files: Array<{name: string; bytes: Uint8Array}> = [];
		const links: Array<string> = [];
		let total = 0;
		for (const attachment of message.attachments ?? []) {
			const fits = files.length < 10 && total + attachment.size <= DISCORD_MAX_UPLOAD;
			const bytes = fits ? await this.readFile(message, attachment) : null;
			if (bytes) {
				total += bytes.length;
				files.push({name: attachment.filename, bytes});
			} else if (attachment.url) links.push(attachment.url);
		}
		const content = [converted.content, ...links].filter(Boolean).join('\n');
		if (!content && files.length === 0) return;
		const {author} = message;
		const base = {
			username: webhookName(await this.senderName(active, message)),
			// Discord fetches the picture itself, so it only shows when this server can be reached.
			avatar_url:
				message.proxy?.avatar_url ??
				(author.avatar ? `${Config.endpoints.media}/avatars/${author.id}/${author.avatar}.png?size=128` : undefined),
			allowed_mentions: {parse: [], users: converted.mentionedUsers.slice(0, 100)},
		};
		const parts = content ? splitContent(content, DISCORD_MAX_CONTENT) : [''];
		const ids: Array<string> = [];
		for (const [index, part] of parts.entries()) {
			const posted = await discordRequest<{id: string}>(
				'POST',
				`/webhooks/${link.discordWebhookId}/${link.discordWebhookToken}?wait=true`,
				{body: {...base, content: part || undefined}, files: index === parts.length - 1 ? files : []},
			);
			ids.push(posted.id);
		}
		await saveMirror({
			channelId: link.channelId,
			from: 'sparkcord',
			discordIds: ids,
			sparkcordId: message.id,
			hash: contentHash(converted.content),
		});
	}

	private async readFile(
		message: SparkcordMessage,
		attachment: {id: string; filename: string},
	): Promise<Uint8Array | null> {
		try {
			return await getWorkerDependencies().storageService.readObject(
				Config.s3.buckets.cdn,
				makeAttachmentCdnKey(
					createChannelID(BigInt(message.channel_id)),
					BigInt(attachment.id),
					attachment.filename,
				),
				DISCORD_MAX_UPLOAD,
			);
		} catch (error) {
			Logger.warn({error}, '[bridge] could not read a file for Discord');
			return null;
		}
	}

	private async editOnDiscord(active: ActiveLink, message: SparkcordMessage): Promise<void> {
		// Updates also come for link previews and pins.
		if (typeof message.content !== 'string') return;
		const {link} = active;
		const mirror = await mirrorOfSparkcord(message.id);
		if (mirror?.from !== 'sparkcord') return;
		const {content, mentionedUsers} = await this.convertFromSparkcord(active, message);
		const hash = contentHash(content);
		if (hash === mirror.hash) return;
		const parts = splitContent(content, DISCORD_MAX_CONTENT);
		const path = `/webhooks/${link.discordWebhookId}/${link.discordWebhookToken}/messages`;
		const kept: Array<string> = [];
		for (const [index, id] of mirror.ids.entries()) {
			if (index > 0 && index >= parts.length) {
				await discordRequest('DELETE', `${path}/${id}`);
				continue;
			}
			// If it became longer than the messages it was split into, the last one is cut off.
			const text = index === mirror.ids.length - 1 ? parts.slice(index).join('\n') : (parts[index] ?? '');
			await discordRequest('PATCH', `${path}/${id}`, {
				body: {
					content: text.slice(0, DISCORD_MAX_CONTENT),
					allowed_mentions: {parse: [], users: mentionedUsers.slice(0, 100)},
				},
			});
			kept.push(id);
		}
		await saveMirror({
			channelId: link.channelId,
			from: 'sparkcord',
			discordIds: kept,
			sparkcordId: message.id,
			hash,
		});
	}

	private async deleteOnDiscord(link: BridgeLink, messageId: string): Promise<void> {
		const mirror = await mirrorOfSparkcord(messageId);
		// Removing a copy here doesn't remove what someone wrote on Discord.
		if (mirror?.from !== 'sparkcord') return;
		await deleteMirror(link.channelId, mirror.ids, messageId);
		for (const id of mirror.ids) {
			await discordRequest(
				'DELETE',
				`/webhooks/${link.discordWebhookId}/${link.discordWebhookToken}/messages/${id}`,
			).catch((error) => {
				if (!(error instanceof DiscordApiError) || error.status !== 404) throw error;
			});
		}
	}
}

export const discordBridge = new DiscordBridge();
