// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Sparkcord's Discord bridge: its community settings, and the people list of a linked
// channel. The bot token goes in and never comes back out.

import {type ChannelID, createChannelID, createGuildID, type GuildID} from '@app/api/BrandedTypes';
import {canSeeChannel, discordAvatarUrl, discordUserName} from '@app/api/discord_bridge/BridgeFormat';
import {discordBridge} from '@app/api/discord_bridge/DiscordBridge';
import {DiscordApiError, discordRequest, inspectToken} from '@app/api/discord_bridge/DiscordConnection';
import {DiscordChannelTypes, type DiscordGuild, type DiscordMember} from '@app/api/discord_bridge/DiscordTypes';
import {viewerFromCtx} from '@app/api/experiment/ChannelThreadsGate';
import {DefaultUserOnly, LoginRequired} from '@app/api/middleware/AuthMiddleware';
import {RateLimitMiddleware} from '@app/api/middleware/RateLimitMiddleware';
import {OpenAPI} from '@app/api/middleware/ResponseTypeMiddleware';
import {getMediaService} from '@app/api/middleware/ServiceRegistry';
import {RateLimitConfigs} from '@app/api/RateLimitConfig';
import type {HonoApp, HonoEnv} from '@app/api/types/HonoEnv';
import {Validator} from '@app/api/Validator';
import {ChannelTypes, Permissions} from '@fluxer/constants/src/ChannelConstants';
import {UnknownMessageError} from '@fluxer/errors/src/domains/channel/UnknownMessageError';
import {ChannelCreateRequest} from '@fluxer/schema/src/domains/channel/ChannelRequestSchemas';
import {GuildIdParam} from '@fluxer/schema/src/domains/common/CommonParamSchemas';
import {SnowflakeType} from '@fluxer/schema/src/primitives/SchemaPrimitives';
import type {Context} from 'hono';
import {z} from 'zod';

const WEBHOOK_NAME = 'Sparkcord bridge';
const MAX_LINKS = 100;
/** People shown in the list of a linked channel. */
const MAX_PEOPLE = 1000;
/** Add reactions, view, send, embed links, attach files, read history, use emojis, manage webhooks. */
const BOT_PERMISSIONS = [6n, 10n, 11n, 14n, 15n, 16n, 18n, 29n].reduce((sum, bit) => sum | (1n << bit), 0n);

const security: Array<'bearerToken' | 'sessionToken'> = ['bearerToken', 'sessionToken'];
const tags = ['Sparkcord'];

const Snowflake = z.string().regex(/^\d{1,20}$/);
const LinkParam = GuildIdParam.extend({channel_id: SnowflakeType});
const SetBotRequest = z.object({token: z.string().trim().min(20).max(200)});
const LinkRequest = z.object({
	discord_guild_id: Snowflake,
	discord_channel_id: Snowflake,
	/** An existing channel to link. Without it, a new one is made. */
	channel_id: Snowflake.nullish(),
});

const BridgeResponse = z.object({
	bot: z.object({id: z.string(), name: z.string()}).nullable(),
	status: z.enum(['connecting', 'connected', 'error']).nullable(),
	error: z.string().nullable(),
	missing_intents: z.array(z.enum(['presences', 'members', 'content'])),
	invite_url: z.string().nullable(),
	servers: z.array(
		z.object({
			id: z.string(),
			name: z.string(),
			icon_url: z.string().nullable(),
			channels: z.array(z.object({id: z.string(), name: z.string(), category: z.string().nullable()})),
		}),
	),
	links: z.array(
		z.object({
			channel_id: z.string(),
			discord_guild_id: z.string(),
			discord_channel_id: z.string(),
			error: z.string().nullable(),
		}),
	),
});

const LinkedChannelsResponse = z.object({
	channels: z.array(z.object({channel_id: z.string(), server: z.string(), channel: z.string()})),
});

const PeopleResponse = z.object({
	server: z.string(),
	total: z.number().int(),
	groups: z.array(
		z.object({
			id: z.string(),
			name: z.string(),
			count: z.number().int(),
			people: z.array(
				z.object({
					id: z.string(),
					name: z.string(),
					username: z.string(),
					avatar_url: z.string(),
					color: z.number().int(),
					status: z.string(),
					activity: z.string().nullable(),
					bot: z.boolean(),
					roles: z.array(z.object({name: z.string(), color: z.number().int()})),
				}),
			),
		}),
	),
});

function refuse(ctx: Context<HonoEnv>, status: 400 | 403 | 404 | 409 | 502 | 503, code: string, message: string) {
	return ctx.json({code, message}, status);
}

function refuseDiscord(ctx: Context<HonoEnv>, error: unknown) {
	if (!(error instanceof DiscordApiError)) throw error;
	if (error.status === 401) return refuse(ctx, 400, 'DISCORD_TOKEN_REFUSED', 'Discord does not accept this token.');
	if (error.status === 403) {
		return refuse(ctx, 403, 'DISCORD_NOT_ALLOWED', 'The bot is not allowed to do this on Discord.');
	}
	return refuse(ctx, 502, 'DISCORD_ERROR', `Discord: ${error.message}`);
}

async function requireManager(ctx: Context<HonoEnv>, guildId: GuildID): Promise<void> {
	const {checkPermission} = await ctx
		.get('guildService')
		.getGuildAuthenticated({userId: ctx.get('user').id, guildId});
	await checkPermission(Permissions.MANAGE_GUILD);
}

/** Through this server, so Discord doesn't see who is looking. */
const proxied = (url: string) => getMediaService().getExternalMediaProxyURL(url);

const byPosition = (a: {position?: number}, b: {position?: number}) => (a.position ?? 0) - (b.position ?? 0);

/** Text channels the bot can see, in the order Discord shows them. */
function listChannels(guild: DiscordGuild, botId: string) {
	const all = [...guild.channels.values()];
	const bot = guild.members.get(botId);
	const categories = all.filter((channel) => channel.type === DiscordChannelTypes.CATEGORY).sort(byPosition);
	const texts = all
		.filter((channel) => channel.type === DiscordChannelTypes.TEXT || channel.type === DiscordChannelTypes.ANNOUNCEMENT)
		.filter((channel) => !bot || canSeeChannel(guild, channel.id, bot))
		.sort(byPosition);
	return [null, ...categories].flatMap((category) =>
		texts
			.filter((channel) => (channel.parent_id ?? null) === (category?.id ?? null))
			.map((channel) => ({id: channel.id, name: channel.name ?? '', category: category?.name ?? null})),
	);
}

function describeBridge(guildId: string): z.infer<typeof BridgeResponse> {
	const config = discordBridge.config(guildId);
	const connection = discordBridge.connection(guildId);
	if (!config || !connection) {
		return {bot: null, status: null, error: null, missing_intents: [], invite_url: null, servers: [], links: []};
	}
	return {
		bot: {id: config.botId, name: config.botName},
		status: connection.status,
		error: connection.error,
		missing_intents: connection.missing,
		invite_url: `https://discord.com/oauth2/authorize?client_id=${config.botId}&scope=bot&permissions=${BOT_PERMISSIONS}`,
		servers: [...connection.guilds.values()]
			.sort((a, b) => a.name.localeCompare(b.name))
			.map((guild) => ({
				id: guild.id,
				name: guild.name,
				icon_url: guild.icon ? proxied(`https://cdn.discordapp.com/icons/${guild.id}/${guild.icon}.png?size=64`) : null,
				channels: listChannels(guild, config.botId),
			})),
		links: config.links.map((link) => ({
			channel_id: link.channelId,
			discord_guild_id: link.discordGuildId,
			discord_channel_id: link.discordChannelId,
			error: discordBridge.linkError(link.channelId),
		})),
	};
}

function describePeople(guild: DiscordGuild, channelId: string): z.infer<typeof PeopleResponse> {
	const roles = [...guild.roles.values()].sort((a, b) => b.position - a.position);
	const order = new Map(roles.map((role, index) => [role.id, index]));
	const people = [...guild.members.values()]
		.filter((member) => canSeeChannel(guild, channelId, member))
		.map((member) => ({member, name: discordUserName(member.user, member.nick)}))
		.sort((a, b) => a.name.localeCompare(b.name));
	// Without the presence intent nobody is known to be online, so there is one list.
	const knowsPresence = guild.presences.size > 0;
	const groups = new Map<string, {name: string; rank: number; members: Array<{member: DiscordMember; name: string}>}>();
	for (const person of people) {
		const own = [...person.member.roles].sort((a, b) => (order.get(a) ?? 999) - (order.get(b) ?? 999));
		const hoisted = own.map((id) => guild.roles.get(id)).find((role) => role?.hoist);
		const online = !knowsPresence || guild.presences.has(person.member.user.id);
		const [id, name, rank] = !online
			? ['offline', 'offline', 10_000]
			: hoisted
				? [hoisted.id, hoisted.name, order.get(hoisted.id) ?? 999]
				: ['online', knowsPresence ? 'online' : 'members', 9_999];
		const group = groups.get(id) ?? {name, rank, members: []};
		group.members.push(person);
		groups.set(id, group);
	}
	let room = MAX_PEOPLE;
	return {
		server: guild.name,
		total: people.length,
		groups: [...groups.entries()]
			.sort(([, a], [, b]) => a.rank - b.rank)
			.map(([id, group]) => {
				const shown = group.members.slice(0, room);
				room -= shown.length;
				return {
					id,
					name: group.name,
					count: group.members.length,
					people: shown.map(({member, name}) => {
						const presence = guild.presences.get(member.user.id);
						const roles = [...member.roles]
							.sort((a, b) => (order.get(a) ?? 999) - (order.get(b) ?? 999))
							.flatMap((roleId) => {
								const role = guild.roles.get(roleId);
								return role ? [{name: role.name, color: role.color ?? 0}] : [];
							});
						const colored = roles.map((role) => role.color).find((color) => color !== 0);
						return {
							id: member.user.id,
							name,
							username: member.user.username,
							avatar_url: proxied(discordAvatarUrl(member.user, guild.id, member.avatar)),
							color: colored ?? 0,
							status: presence?.status ?? (knowsPresence ? 'offline' : 'unknown'),
							activity: presence?.activity ?? null,
							bot: member.user.bot === true,
							roles,
						};
					}),
				};
			}),
	};
}

/** The channel to link: the one that was picked, or a new one under the server's category. */
async function prepareChannel(
	ctx: Context<HonoEnv>,
	params: {guildId: GuildID; discordGuild: DiscordGuild; discordChannelId: string; channelId: string | null},
): Promise<{id: ChannelID; made: boolean} | null> {
	const {guildId, discordGuild, discordChannelId, channelId} = params;
	const userId = ctx.get('user').id;
	const viewer = viewerFromCtx(ctx);
	const requestCache = ctx.get('requestCache');
	const {channels} = ctx.get('guildService');
	const existing = await channels.getChannels({userId, guildId, requestCache, viewer});
	if (channelId) {
		const picked = existing.find((channel) => channel.id === channelId && channel.type === ChannelTypes.GUILD_TEXT);
		return picked ? {id: createChannelID(BigInt(channelId)), made: false} : null;
	}
	const create = (data: Record<string, unknown>) =>
		channels.createChannel({userId, guildId, data: ChannelCreateRequest.parse(data), requestCache, viewer});
	const guildKey = guildId.toString();
	let categoryId = discordBridge.config(guildKey)?.categories[discordGuild.id] ?? null;
	if (!existing.some((channel) => channel.id === categoryId)) {
		const category = await create({type: ChannelTypes.GUILD_CATEGORY, name: discordGuild.name.slice(0, 100)});
		categoryId = category.id;
		await discordBridge.saveCategory(guildKey, discordGuild.id, categoryId);
	}
	const source = discordGuild.channels.get(discordChannelId);
	const made = await create({
		type: ChannelTypes.GUILD_TEXT,
		name: source?.name ?? 'discord',
		topic: source?.topic?.slice(0, 1024) || undefined,
		nsfw: source?.nsfw ?? false,
		parent_id: categoryId,
	});
	return {id: createChannelID(BigInt(made.id)), made: true};
}

export function DiscordBridgeController(app: HonoApp) {
	app.get(
		'/guilds/:guild_id/discord-bridge',
		RateLimitMiddleware(RateLimitConfigs.SPARKCORD_BRIDGE_READ),
		LoginRequired,
		DefaultUserOnly,
		Validator('param', GuildIdParam),
		OpenAPI({
			operationId: 'get_discord_bridge',
			summary: 'Get Discord bridge settings',
			responseSchema: BridgeResponse,
			statusCode: 200,
			security,
			tags,
			description: "Gets the community's Discord bridge: its bot, the Discord servers it is in, and linked channels.",
		}),
		async (ctx) => {
			const guildId = createGuildID(ctx.req.valid('param').guild_id);
			await requireManager(ctx, guildId);
			return ctx.json(describeBridge(guildId.toString()));
		},
	);

	app.put(
		'/guilds/:guild_id/discord-bridge',
		RateLimitMiddleware(RateLimitConfigs.SPARKCORD_BRIDGE_WRITE),
		LoginRequired,
		DefaultUserOnly,
		Validator('param', GuildIdParam),
		Validator('json', SetBotRequest),
		OpenAPI({
			operationId: 'set_discord_bridge_bot',
			summary: 'Set the Discord bridge bot',
			responseSchema: BridgeResponse,
			statusCode: 200,
			security,
			tags,
			description: 'Sets the Discord bot that the bridge uses. The token is stored encrypted and never sent back.',
		}),
		async (ctx) => {
			const guildId = createGuildID(ctx.req.valid('param').guild_id);
			await requireManager(ctx, guildId);
			if (!discordBridge.started) return refuse(ctx, 503, 'BRIDGE_NOT_READY', 'The server is still starting.');
			const token = ctx.req.valid('json').token.replace(/^Bot\s+/i, '');
			try {
				const {bot, missing} = await inspectToken(token);
				if (missing.includes('content')) {
					return refuse(ctx, 400, 'DISCORD_NEEDS_CONTENT_INTENT', 'Turn on Message Content Intent for the bot.');
				}
				await discordBridge.setBot(guildId.toString(), {token, id: bot.id, name: bot.username});
			} catch (error) {
				return refuseDiscord(ctx, error);
			}
			return ctx.json(describeBridge(guildId.toString()));
		},
	);

	app.post(
		'/guilds/:guild_id/discord-bridge/reconnect',
		RateLimitMiddleware(RateLimitConfigs.SPARKCORD_BRIDGE_WRITE),
		LoginRequired,
		DefaultUserOnly,
		Validator('param', GuildIdParam),
		OpenAPI({
			operationId: 'reconnect_discord_bridge',
			summary: 'Reconnect the Discord bridge',
			responseSchema: null,
			statusCode: 204,
			security,
			tags,
			description: "Connects the bot again, so that settings just changed in Discord's Developer Portal count.",
		}),
		async (ctx) => {
			const guildId = createGuildID(ctx.req.valid('param').guild_id);
			await requireManager(ctx, guildId);
			discordBridge.restart(guildId.toString());
			return ctx.body(null, 204);
		},
	);

	app.delete(
		'/guilds/:guild_id/discord-bridge',
		RateLimitMiddleware(RateLimitConfigs.SPARKCORD_BRIDGE_WRITE),
		LoginRequired,
		DefaultUserOnly,
		Validator('param', GuildIdParam),
		OpenAPI({
			operationId: 'remove_discord_bridge',
			summary: 'Remove the Discord bridge',
			responseSchema: null,
			statusCode: 204,
			security,
			tags,
			description: 'Forgets the bot and unlinks every channel. The channels and their messages stay.',
		}),
		async (ctx) => {
			const guildId = createGuildID(ctx.req.valid('param').guild_id);
			await requireManager(ctx, guildId);
			await discordBridge.remove(guildId.toString());
			return ctx.body(null, 204);
		},
	);

	app.post(
		'/guilds/:guild_id/discord-bridge/links',
		RateLimitMiddleware(RateLimitConfigs.SPARKCORD_BRIDGE_LINK),
		LoginRequired,
		DefaultUserOnly,
		Validator('param', GuildIdParam),
		Validator('json', LinkRequest),
		OpenAPI({
			operationId: 'link_discord_channel',
			summary: 'Link a Discord channel',
			responseSchema: BridgeResponse,
			statusCode: 200,
			security,
			tags,
			description:
				'Mirrors a Discord channel into a channel of this community and back. Makes a new channel unless one is given. Requires the MANAGE_GUILD, MANAGE_CHANNELS and MANAGE_WEBHOOKS permissions.',
		}),
		async (ctx) => {
			const guildId = createGuildID(ctx.req.valid('param').guild_id);
			await requireManager(ctx, guildId);
			const guildKey = guildId.toString();
			const {discord_guild_id, discord_channel_id, channel_id} = ctx.req.valid('json');
			const config = discordBridge.config(guildKey);
			const discordGuild = discordBridge.connection(guildKey)?.guilds.get(discord_guild_id);
			if (!config || !discordGuild?.channels.has(discord_channel_id)) {
				return refuse(ctx, 404, 'UNKNOWN_DISCORD_CHANNEL', "The bot can't see that Discord channel.");
			}
			const taken = config.links.some(
				(link) => link.discordChannelId === discord_channel_id || link.channelId === channel_id,
			);
			if (taken) return refuse(ctx, 409, 'ALREADY_LINKED', 'That channel is already linked.');
			if (config.links.length >= MAX_LINKS) {
				return refuse(ctx, 400, 'TOO_MANY_LINKS', `A community can link up to ${MAX_LINKS} channels.`);
			}
			// The Discord side first: it is the one most likely to be refused.
			let discordHook: {id: string; token: string};
			try {
				discordHook = await discordRequest('POST', `/channels/${discord_channel_id}/webhooks`, {
					token: config.token,
					body: {name: WEBHOOK_NAME},
				});
			} catch (error) {
				return refuseDiscord(ctx, error);
			}
			const undo = () =>
				discordRequest('DELETE', `/webhooks/${discordHook.id}/${discordHook.token}`).catch(() => undefined);
			try {
				const channel = await prepareChannel(ctx, {
					guildId,
					discordGuild,
					discordChannelId: discord_channel_id,
					channelId: channel_id ?? null,
				});
				if (!channel) {
					await undo();
					return refuse(ctx, 404, 'UNKNOWN_CHANNEL', 'That channel is not in this community.');
				}
				const webhook = await ctx.get('webhookService').createWebhook({
					userId: ctx.get('user').id,
					viewer: viewerFromCtx(ctx),
					channelId: channel.id,
					data: {name: WEBHOOK_NAME},
				});
				await discordBridge.addLink(guildKey, {
					channelId: channel.id.toString(),
					webhookId: webhook.id.toString(),
					webhookToken: webhook.token,
					discordGuildId: discord_guild_id,
					discordChannelId: discord_channel_id,
					discordWebhookId: discordHook.id,
					discordWebhookToken: discordHook.token,
				});
			} catch (error) {
				await undo();
				throw error;
			}
			return ctx.json(describeBridge(guildKey));
		},
	);

	app.delete(
		'/guilds/:guild_id/discord-bridge/links/:channel_id',
		RateLimitMiddleware(RateLimitConfigs.SPARKCORD_BRIDGE_LINK),
		LoginRequired,
		DefaultUserOnly,
		Validator('param', LinkParam),
		OpenAPI({
			operationId: 'unlink_discord_channel',
			summary: 'Unlink a Discord channel',
			responseSchema: BridgeResponse,
			statusCode: 200,
			security,
			tags,
			description: 'Stops mirroring. The channel and its messages stay on both sides.',
		}),
		async (ctx) => {
			const {guild_id, channel_id} = ctx.req.valid('param');
			const guildId = createGuildID(guild_id);
			await requireManager(ctx, guildId);
			await discordBridge.removeLink(guildId.toString(), channel_id.toString());
			return ctx.json(describeBridge(guildId.toString()));
		},
	);

	// Discord's emojis in linked channels, through this server's media proxy. Pictures load
	// without signing in, so this needs none: it only ever points at Discord's emoji pictures.
	app.get(
		'/sparkcord/discord-emojis/:emoji',
		RateLimitMiddleware(RateLimitConfigs.SPARKCORD_BRIDGE_READ),
		Validator('param', z.object({emoji: z.string().regex(/^\d{1,20}(\.gif)?$/)})),
		OpenAPI({
			operationId: 'get_discord_emoji',
			summary: 'Show an emoji from Discord',
			responseSchema: null,
			statusCode: 302,
			security: [],
			tags,
			description: 'Sends the picture of a Discord emoji, for messages copied from Discord.',
		}),
		async (ctx) => {
			const {emoji} = ctx.req.valid('param');
			const [id, gif] = emoji.split('.');
			// Discord has newer animated emojis only as WebP, not as GIF.
			const url = `https://cdn.discordapp.com/emojis/${id}.webp?size=96&quality=lossless${gif ? '&animated=true' : ''}`;
			ctx.header('Cache-Control', 'public, max-age=86400');
			return ctx.redirect(getMediaService().getExternalMediaProxyURL(url), 302);
		},
	);

	// Files that stayed on Discord: an address that keeps working, where Discord's own links
	// stop after a day. Like other attachments, they load without signing in.
	app.get(
		'/sparkcord/discord-files/:message_id/:file_id/:filename',
		RateLimitMiddleware(RateLimitConfigs.SPARKCORD_BRIDGE_FILES),
		Validator(
			'param',
			z.object({
				message_id: z.string().regex(/^\d{1,20}$/),
				file_id: z.string().regex(/^\d{1,20}$/),
				filename: z.string().max(1024),
			}),
		),
		OpenAPI({
			operationId: 'get_discord_file',
			summary: 'Show a file from Discord',
			responseSchema: null,
			statusCode: 302,
			security: [],
			tags,
			description: 'Sends a file of a message copied from Discord, which is kept on Discord.',
		}),
		async (ctx) => {
			const {message_id, file_id} = ctx.req.valid('param');
			const file = await discordBridge.fileLink(message_id, file_id);
			if (!file) throw new UnknownMessageError();
			const target = new URL(getMediaService().getExternalMediaProxyURL(file.url));
			// Size and format asked for by the app.
			for (const [name, value] of new URL(ctx.req.url).searchParams) target.searchParams.set(name, value);
			ctx.header('Cache-Control', 'private, max-age=1800');
			return ctx.redirect(target.toString(), 302);
		},
	);

	app.get(
		'/guilds/:guild_id/discord-bridge/channels',
		RateLimitMiddleware(RateLimitConfigs.SPARKCORD_BRIDGE_READ),
		LoginRequired,
		DefaultUserOnly,
		Validator('param', GuildIdParam),
		OpenAPI({
			operationId: 'list_bridged_channels',
			summary: 'List channels linked to Discord',
			responseSchema: LinkedChannelsResponse,
			statusCode: 200,
			security,
			tags,
			description: 'Lists which channels you can see are linked to Discord, and to what.',
		}),
		async (ctx) => {
			const guildId = createGuildID(ctx.req.valid('param').guild_id);
			const key = guildId.toString();
			const links = discordBridge.config(key)?.links ?? [];
			const visible = await ctx.get('guildService').channels.getChannels({
				userId: ctx.get('user').id,
				guildId,
				requestCache: ctx.get('requestCache'),
				viewer: viewerFromCtx(ctx),
			});
			const ids = new Set(visible.map((channel) => channel.id));
			const guilds = discordBridge.connection(key)?.guilds;
			return ctx.json({
				channels: links
					.filter((link) => ids.has(link.channelId))
					.map((link) => {
						const guild = guilds?.get(link.discordGuildId);
						return {
							channel_id: link.channelId,
							server: guild?.name ?? 'Discord',
							channel: guild?.channels.get(link.discordChannelId)?.name ?? '',
						};
					}),
			});
		},
	);

	app.get(
		'/guilds/:guild_id/discord-bridge/channels/:channel_id/people',
		RateLimitMiddleware(RateLimitConfigs.SPARKCORD_BRIDGE_READ),
		LoginRequired,
		DefaultUserOnly,
		Validator('param', LinkParam),
		OpenAPI({
			operationId: 'list_bridged_people',
			summary: 'List people in the linked Discord channel',
			responseSchema: PeopleResponse,
			statusCode: 200,
			security,
			tags,
			description: 'Lists who can see the Discord channel that this channel is linked to, grouped like on Discord.',
		}),
		async (ctx) => {
			const {guild_id, channel_id} = ctx.req.valid('param');
			const channelId = createChannelID(channel_id);
			// Refuses people who can't see the channel.
			await ctx.get('channelService').channelData.operations.getChannel({
				userId: ctx.get('user').id,
				viewer: viewerFromCtx(ctx),
				channelId,
			});
			const key = guild_id.toString();
			const link = discordBridge.config(key)?.links.find((entry) => entry.channelId === channelId.toString());
			const guild = link && discordBridge.connection(key)?.guilds.get(link.discordGuildId);
			if (!link || !guild) return refuse(ctx, 404, 'NOT_LINKED', 'This channel is not linked to Discord right now.');
			return ctx.json(describePeople(guild, link.discordChannelId));
		},
	);
}
