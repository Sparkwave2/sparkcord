// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Sparkcord's Discord bridge. A community can link its channels to channels on Discord
// servers its bot is in: what is said in one shows up in the other, with the sender's name
// and picture. Runs inside the API, so it works whenever the server does.

import {
	createChannelID,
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
	type BridgeFiles,
	describeFiles,
	discordFiles,
	linkLifetimeSeconds,
	withFiles,
	withForwardedFiles,
} from '@app/api/discord_bridge/BridgeFiles';
import {
	contentHash,
	convertPoll,
	DISCORD_MAX_CONTENT,
	discordAvatarUrl,
	discordEmbeds,
	discordToSparkcord,
	discordUserName,
	pollAsText,
	type SparkcordMessage,
	sparkcordToDiscord,
	sparkcordUserName,
	splitContent,
	truncate,
	webhookName,
} from '@app/api/discord_bridge/BridgeFormat';
import {
	addDiscordReaction,
	hasSparkcordReaction,
	removeDiscordReactions,
} from '@app/api/discord_bridge/BridgeReactions';
import {
	type BridgeConfig,
	type BridgeLink,
	botMessages,
	deleteConfig,
	deleteMirror,
	discordEmojis,
	discordPeople,
	filesOf,
	forgetMessage,
	loadConfigs,
	markBotMessage,
	mirrorOfDiscord,
	mirrorOfSparkcord,
	saveConfig,
	savedLink,
	saveFiles,
	saveLink,
	saveMirror,
	savePerson,
} from '@app/api/discord_bridge/BridgeStore';
import {setBridgeListener, setBridgePeople, setBridgeWebhooks} from '@app/api/discord_bridge/BridgeTap';
import {DiscordApiError, DiscordConnection, discordRequest} from '@app/api/discord_bridge/DiscordConnection';
import type {
	DiscordAttachment,
	DiscordGuild,
	DiscordMessage,
	DiscordReactionEvent,
	DiscordVoteEvent,
} from '@app/api/discord_bridge/DiscordTypes';
import {Logger} from '@app/api/Logger';
import {createRequestCache} from '@app/api/middleware/RequestCacheMiddleware';
import {getMediaService, getSnowflakeService} from '@app/api/middleware/ServiceRegistry';
import {WebhookService} from '@app/api/webhook/WebhookService';
import {getWorkerDependencies} from '@app/api/worker/WorkerContext';
import {snowflakeToDate} from '@fluxer/snowflake/src/Snowflake';
import {NotAPollMessageError} from '@fluxer/errors/src/domains/channel/NotAPollMessageError';
import {UnknownMessageError} from '@fluxer/errors/src/domains/channel/UnknownMessageError';
import {UnknownWebhookError} from '@fluxer/errors/src/domains/webhook/UnknownWebhookError';
import {WebhookMessageRequest} from '@fluxer/schema/src/domains/webhook/WebhookRequestSchemas';

/** Discord's limit for what a webhook may upload in one message. */
const DISCORD_MAX_UPLOAD = 10 * 1024 * 1024;
/** Ordinary messages, replies and command answers. Not joins, pins, boosts and the like. */
const DISCORD_MIRRORED_TYPES = new Set([0, 19, 20, 23]);
const SPARKCORD_MIRRORED_TYPES = new Set([0, 19]);
const UNKNOWN_DISCORD_WEBHOOK = 10015;
const UNKNOWN_DISCORD_EMOJI = 10014;

interface ActiveLink {
	config: BridgeConfig;
	link: BridgeLink;
	/** One message at a time, so order is kept and an edit can't overtake its message. */
	queue: Promise<void>;
	error: string | null;
}

/** The parts of a message going out or being read that the bridge looks at. */
interface ReadMessage {
	id?: string;
	channel_id?: string;
	webhook_id?: string;
	content?: string | null;
	author?: {bot?: boolean};
	attachments?: Array<{id?: unknown}>;
	reactions?: Array<{emoji: {id?: string | null; discord?: boolean}}>;
	referenced_message?: ReadMessage | null;
	message_reference?: {message_id?: string | null} | null;
	message_snapshots?: Array<{content?: string | null; attachments?: Array<{id?: unknown}> | null}> | null;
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
		setBridgePeople(discordPeople);
		setBridgeListener(
			(guildId, event, data) => this.handleSparkcord(guildId, event, data),
			(messages) => this.rewrite(messages),
		);
		for (const config of await loadConfigs()) this.activate(config);
		Logger.info({communities: this.configs.size}, '[bridge] Discord bridge started');
	}

	stop(): void {
		setBridgeListener(null);
		setBridgePeople(null);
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
				// The bot's own reactions stand for people on Sparkcord, who are already here.
				case 'MESSAGE_REACTION_ADD':
					if (data.user_id !== config.botId) this.enqueue(active, () => this.reactOnSparkcord(active, data));
					break;
				case 'MESSAGE_REACTION_REMOVE':
					this.enqueue(active, () =>
						this.unreactOnSparkcord(link, data.message_id, {userId: data.user_id, emoji: data.emoji}),
					);
					break;
				case 'MESSAGE_REACTION_REMOVE_EMOJI':
					this.enqueue(active, () => this.unreactOnSparkcord(link, data.message_id, {emoji: data.emoji}));
					break;
				case 'MESSAGE_REACTION_REMOVE_ALL':
					this.enqueue(active, () => this.unreactOnSparkcord(link, data.message_id, {}));
					break;
				case 'MESSAGE_POLL_VOTE_ADD':
				case 'MESSAGE_POLL_VOTE_REMOVE':
					this.enqueue(active, () => this.voteOnSparkcord(active, data, type === 'MESSAGE_POLL_VOTE_ADD'));
					break;
				case 'CHANNEL_DELETE':
					this.unlinkDeleted(config.guildId, link.channelId);
			}
		}
	}

	private async reactOnSparkcord(active: ActiveLink, event: DiscordReactionEvent): Promise<void> {
		const mirror = await mirrorOfDiscord(active.link.channelId, event.message_id);
		if (!mirror) return;
		await addDiscordReaction({
			guildId: createGuildID(BigInt(active.config.guildId)),
			channelId: active.link.channelId,
			messageId: mirror.ids[0]!,
			event,
			person: this.discordPerson(active, event.user_id, event.member),
		});
	}

	private async unreactOnSparkcord(
		link: BridgeLink,
		discordMessageId: string,
		which: {userId?: string; emoji?: DiscordReactionEvent['emoji']},
	): Promise<void> {
		const mirror = await mirrorOfDiscord(link.channelId, discordMessageId);
		if (!mirror) return;
		await removeDiscordReactions({channelId: link.channelId, messageId: mirror.ids[0]!, ...which});
	}

	/** Votes on either side's poll that were cast on Discord. Discord has no way to send it ours. */
	private async voteOnSparkcord(active: ActiveLink, event: DiscordVoteEvent, voted: boolean): Promise<void> {
		const {link} = active;
		const mirror = await mirrorOfDiscord(link.channelId, event.message_id);
		if (!mirror) return;
		if (voted) await savePerson(event.user_id, this.discordPerson(active, event.user_id));
		await getWorkerDependencies()
			.channelService.interactions.setDiscordVote({
				channelId: createChannelID(BigInt(link.channelId)),
				messageId: createMessageID(BigInt(mirror.ids[0]!)),
				userId: createUserID(BigInt(event.user_id)),
				answerId: event.answer_id,
				voted,
			})
			.catch((error) => {
				// Shown as text here, because polls are off, or deleted.
				if (!(error instanceof NotAPollMessageError || error instanceof UnknownMessageError)) throw error;
			});
	}

	private discordPerson(active: ActiveLink, userId: string, member?: DiscordReactionEvent['member']) {
		const known = member ?? this.discordGuild(active)?.members.get(userId);
		return {name: discordUserName(known?.user, known?.nick), username: known?.user.username ?? 'unknown'};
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

	/**
	 * What each bridge webhook is sending right now. The message goes out to everyone before
	 * its id is known here, so it can't be looked up yet.
	 */
	private readonly sending = new Map<string, {isBot: boolean; files: BridgeFiles | null; since: number}>();

	private beingSent(message: ReadMessage) {
		const current = message.webhook_id ? this.sending.get(message.webhook_id) : undefined;
		if (!current || !message.id) return null;
		// Older messages of the same webhook can be read meanwhile.
		return snowflakeToDate(BigInt(message.id)).getTime() >= current.since ? current : null;
	}

	private isBridgeWebhook(id: unknown): id is string {
		if (typeof id !== 'string') return false;
		for (const active of this.bySparkcord.values()) if (active.link.webhookId === id) return true;
		return false;
	}

	/**
	 * Messages about to be read. Copies of what people wrote on Discord aren't shown as bots
	 * (Discord's bots are), get the files that stayed on Discord, and reactions with Discord's
	 * emojis are marked so the app knows where the picture is.
	 */
	private async rewrite<T>(messages: Array<T>): Promise<Array<T>> {
		const all = (messages as Array<ReadMessage>).flatMap((message) =>
			message?.referenced_message ? [message, message.referenced_message] : message ? [message] : [],
		);
		const forwarded = (message: ReadMessage) =>
			message.message_snapshots?.length ? (message.message_reference?.message_id ?? null) : null;
		const copies = all.flatMap((message) => (message.id && message.webhook_id ? [message.id] : []));
		const bridged = all.flatMap((message) => (message.id && this.isBridgeWebhook(message.webhook_id) ? [message.id] : []));
		const emojiIds = all.flatMap((message) =>
			message.channel_id && this.bySparkcord.has(message.channel_id)
				? (message.reactions ?? []).flatMap(({emoji}) => (emoji.id ? [emoji.id] : []))
				: [],
		);
		const sources = all.flatMap((message) => forwarded(message) ?? []);
		if (copies.length === 0 && emojiIds.length === 0 && sources.length === 0) return messages;
		const [bots, files, emojis] = await Promise.all([
			botMessages(bridged),
			filesOf([...new Set([...copies, ...sources])]),
			discordEmojis([...new Set(emojiIds)]),
		]);
		const base = Config.endpoints.apiPublic;
		const fix = (original: ReadMessage): ReadMessage => {
			let message = original;
			const sending = this.beingSent(message);
			const own = message.webhook_id ? (files.get(message.id ?? '') ?? sending?.files) : null;
			// Without the bot there is nobody to ask Discord for the files.
			if (own && this.configs.has(own.guildId)) message = withFiles(message, message.id!, own, base);
			const source = files.get(forwarded(message) ?? '');
			if (source && this.configs.has(source.guildId)) message = withForwardedFiles(message, source, base);
			if (message.author && this.isBridgeWebhook(message.webhook_id)) {
				const bot = bots.has(message.id ?? '') || sending?.isBot;
				message = {...message, author: {...message.author, bot: bot || undefined}};
			}
			if (emojis.size > 0 && message.reactions) {
				message = {
					...message,
					reactions: message.reactions.map((reaction) =>
						reaction.emoji.id && emojis.has(reaction.emoji.id)
							? {...reaction, emoji: {...reaction.emoji, discord: true}}
							: reaction,
					),
				};
			}
			return message.referenced_message ? {...message, referenced_message: fix(message.referenced_message)} : message;
		};
		return (messages as Array<ReadMessage>).map((message) => (message ? fix(message) : message) as T);
	}

	private async copyToSparkcord(active: ActiveLink, message: DiscordMessage): Promise<void> {
		const {link} = active;
		const {content: text, embeds, replyTo} = await this.convertFromDiscord(active, message);
		const attachments = discordFiles(message);
		const files = attachments.length > 0 ? this.describe(active, message, attachments) : null;
		const content = text || files?.placeholder || '';
		const poll = message.poll ? await this.pollForSparkcord(active, message.poll) : null;
		if (!content && embeds.length === 0 && !poll) return;
		const send = (body: {content: string; embeds?: unknown; message_reference?: unknown; poll?: unknown}) => {
			const {attachments: _none, ...data} = WebhookMessageRequest.parse({...body, content: body.content || undefined});
			return this.webhooks.executeWebhook({
				webhookId: createWebhookID(BigInt(link.webhookId)),
				token: createWebhookToken(link.webhookToken),
				requestCache: createRequestCache(),
				data: {
					...data,
					username: discordUserName(message.author, message.member?.nick),
					avatar_url: discordAvatarUrl(message.author, link.discordGuildId, message.member?.avatar),
				},
			});
		};
		let sent: {id: bigint};
		// Messages of a link go out one at a time, so this covers just this one.
		const isBot = Boolean(message.author?.bot);
		this.sending.set(link.webhookId, {isBot, files, since: Date.now() - 1000});
		try {
			sent = await send({
				content,
				embeds: embeds.length > 0 ? embeds : undefined,
				message_reference: replyTo ? {message_id: replyTo} : undefined,
				poll: poll ?? undefined,
			});
			if (files) await this.keepFiles(sent.id.toString(), files, attachments);
		} catch (error) {
			const plain = [content, message.poll ? pollAsText(message.poll) : ''].filter(Boolean).join('\n');
			const hadExtras = embeds.length > 0 || replyTo !== null || poll !== null;
			if (error instanceof UnknownWebhookError || !hadExtras || !plain) throw error;
			// An embed Sparkcord doesn't take, polls are off, or the message replied to is gone here.
			Logger.warn({error, channelId: link.channelId}, '[bridge] sending a message again as plain text');
			sent = await send({content: plain});
			if (files) await this.keepFiles(sent.id.toString(), files, attachments);
		} finally {
			this.sending.delete(link.webhookId);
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

	private describe({config, link}: ActiveLink, message: DiscordMessage, attachments: Array<DiscordAttachment>) {
		const where = {guildId: config.guildId, discordChannelId: link.discordChannelId, discordMessageId: message.id};
		return describeFiles(where, attachments);
	}

	private async pollForSparkcord({config}: ActiveLink, poll: NonNullable<DiscordMessage['poll']>) {
		const emojis = await getWorkerDependencies().guildRepository.listEmojis(createGuildID(BigInt(config.guildId)));
		return convertPoll(poll, (name) => emojis.find((emoji) => emoji.name === name)?.id.toString() ?? null);
	}

	/** Keeps track of a message's files, which stay on Discord, and of their links for now. */
	private async keepFiles(sparkcordId: string, files: BridgeFiles, attachments: Array<DiscordAttachment>): Promise<void> {
		await saveFiles(sparkcordId, files);
		await Promise.all(attachments.map((file) => saveLink(file.id, file.url, linkLifetimeSeconds(file.url))));
	}

	private readonly linkRequests = new Map<string, Promise<Map<string, string>>>();

	/** Discord's link to a file right now, or null when the file is gone. */
	async fileLink(sparkcordId: string, fileId: string): Promise<{url: string; contentType: string | null} | null> {
		const files = (await filesOf([sparkcordId])).get(sparkcordId);
		const file = files?.files.find((candidate) => candidate.id === fileId);
		if (!files || !file) return null;
		const contentType = file.content_type ?? null;
		const saved = await savedLink(fileId);
		if (saved) return {url: saved, contentType};
		// A message with ten pictures asks once, not ten times.
		const request = this.linkRequests.get(sparkcordId) ?? this.refreshLinks(files);
		this.linkRequests.set(sparkcordId, request);
		try {
			const url = (await request).get(fileId);
			return url ? {url, contentType} : null;
		} finally {
			this.linkRequests.delete(sparkcordId);
		}
	}

	private async refreshLinks({guildId, discordChannelId, discordMessageId}: BridgeFiles): Promise<Map<string, string>> {
		const token = this.configs.get(guildId)?.token;
		if (!token) return new Map();
		const path = `/channels/${discordChannelId}/messages/${discordMessageId}`;
		const message = await discordRequest<DiscordMessage>('GET', path, {token}).catch((error) => {
			// Deleted, or the bot can't see it any more.
			if (error instanceof DiscordApiError && [403, 404].includes(error.status)) return null;
			throw error;
		});
		const files = message ? discordFiles(message) : [];
		await Promise.all(files.map((file) => saveLink(file.id, file.url, linkLifetimeSeconds(file.url))));
		return new Map(files.map((file) => [file.id, file.url]));
	}

	private async editOnSparkcord(active: ActiveLink, message: DiscordMessage): Promise<void> {
		// Discord also sends updates when it adds a link preview.
		if (typeof message.content !== 'string') return;
		const {link} = active;
		const mirror = await mirrorOfDiscord(link.channelId, message.id);
		if (mirror?.from !== 'discord') return;
		const sparkcordId = mirror.ids[0]!;
		if (message.poll) {
			if (message.poll.results?.is_finalized) {
				await getWorkerDependencies().channelService.messages.polls.endCopiedPoll(
					createChannelID(BigInt(link.channelId)),
					createMessageID(BigInt(sparkcordId)),
				);
			}
			return;
		}
		const {content: text, embeds} = await this.convertFromDiscord(active, message);
		const hash = contentHash(text);
		const before = (await filesOf([sparkcordId])).get(sparkcordId);
		let files = before;
		if (before && message.attachments) {
			// Files can be taken off a message afterwards.
			const attachments = discordFiles(message);
			files = this.describe(active, message, attachments);
			if (attachments.length !== before.files.length) await this.keepFiles(sparkcordId, files, attachments);
		}
		const content = text || files?.placeholder || '';
		const sameFiles = before?.files.length === files?.files.length;
		if ((!content && embeds.length === 0) || (hash === mirror.hash && sameFiles && embeds.length === 0)) return;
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
		await forgetMessage(sparkcordId);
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
				if (data.from_discord) return;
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
			const isDiscords = (await discordEmojis([emoji.id])).has(emoji.id);
			code = same ? `${same.name}:${same.id}` : isDiscords ? `${emoji.name}:${emoji.id}` : null;
		}
		if (!code) return;
		if (!add && (await hasSparkcordReaction(link.channelId, data.message_id, emoji))) return;
		await discordRequest(
			add ? 'PUT' : 'DELETE',
			`/channels/${link.discordChannelId}/messages/${target}/reactions/${encodeURIComponent(code)}/@me`,
			{token: config.token},
		).catch((error) => {
			const gone = error instanceof DiscordApiError && (error.status === 404 || error.code === UNKNOWN_DISCORD_EMOJI);
			if (!gone) throw error;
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
		const guildEmojis = this.discordGuild(active)?.emojis ?? [];
		const {poll} = message;
		if (!content && files.length === 0 && !poll) return;
		const {author} = message;
		const base = {
			username: webhookName(await this.senderName(active, message)),
			// Discord fetches the picture itself, so it only shows when this server can be reached.
			avatar_url:
				message.proxy?.avatar_url ??
				(author.avatar ? `${Config.endpoints.media}/avatars/${author.id}/${author.avatar}.png?size=128` : undefined),
			allowed_mentions: {parse: [], users: converted.mentionedUsers.slice(0, 100)},
		};
		const parts = content || files.length > 0 ? splitContent(content, DISCORD_MAX_CONTENT) : [];
		if (files.length > 0 && parts.length === 0) parts.push('');
		const ids: Array<string> = [];
		const webhook = `/webhooks/${link.discordWebhookId}/${link.discordWebhookToken}?wait=true`;
		for (const [index, part] of parts.entries()) {
			const posted = await discordRequest<{id: string}>(
				'POST',
				webhook,
				{body: {...base, content: part || undefined}, files: index === parts.length - 1 ? files : []},
			);
			ids.push(posted.id);
		}
		if (poll) {
			// Last, so that reactions and votes on "the" copy are about the poll.
			const copy = convertPoll(poll, (name) => guildEmojis.find((emoji) => emoji.name === name)?.id ?? null);
			const post = (body: object) => discordRequest<{id: string}>('POST', webhook, {body: {...base, ...body}});
			const posted = await post({poll: copy}).catch((error) => {
				if (!(error instanceof DiscordApiError) || error.status !== 400) throw error;
				Logger.warn({error}, '[bridge] Discord did not take a poll, sending it as text');
				return post({content: truncate(pollAsText(poll), DISCORD_MAX_CONTENT)});
			});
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
		// A poll comes last, in a message of its own that can't be edited.
		const texts = message.poll ? mirror.ids.slice(0, -1) : mirror.ids;
		for (const [index, id] of texts.entries()) {
			if (index > 0 && index >= parts.length) {
				await discordRequest('DELETE', `${path}/${id}`);
				continue;
			}
			// If it became longer than the messages it was split into, the last one is cut off.
			const text = index === texts.length - 1 ? parts.slice(index).join('\n') : (parts[index] ?? '');
			await discordRequest('PATCH', `${path}/${id}`, {
				body: {
					content: text.slice(0, DISCORD_MAX_CONTENT),
					allowed_mentions: {parse: [], users: mentionedUsers.slice(0, 100)},
				},
			});
			kept.push(id);
		}
		if (message.poll) kept.push(mirror.ids.at(-1)!);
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
		if (mirror?.from === 'discord') await forgetMessage(messageId);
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
