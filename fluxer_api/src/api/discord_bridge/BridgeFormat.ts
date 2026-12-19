// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Sparkcord's Discord bridge: turning a message from one side into one for the other.
// Mentions and custom emojis carry ids that mean nothing on the other side, so they are
// looked up by name there, or written out.

import {createHash} from 'node:crypto';
import {MAX_POLL_DURATION_HOURS} from '@fluxer/constants/src/LimitConstants';
import type {
	DiscordEmbed,
	DiscordGuild,
	DiscordMember,
	DiscordMessage,
	DiscordPoll,
	DiscordUser,
} from '@app/api/discord_bridge/DiscordTypes';

export const DISCORD_MAX_CONTENT = 2000;
export const SPARKCORD_MAX_CONTENT = 4000;
const CUSTOM_EMOJI = /<(a?):(\w{1,32}):(\d{1,20})>/g;
const CDN = 'https://cdn.discordapp.com';

interface PollMedia {
	text: string;
	emoji?: {id?: string | null; name?: string | null} | null;
}

/** A poll as Sparkcord sends it out, with an end, and as it is made, with a length in hours. */
export interface SparkcordPoll {
	question: {text: string};
	answers: ReadonlyArray<{poll_media: PollMedia}>;
	expiry?: string | null;
	allow_multiselect?: boolean;
}

export interface NewPoll {
	question: {text: string};
	answers: Array<{poll_media: PollMedia}>;
	duration: number;
	allow_multiselect: boolean;
	layout_type: 1;
}

export interface SparkcordMessage {
	id: string;
	channel_id: string;
	type?: number;
	content?: string;
	webhook_id?: string | null;
	author: {id: string; username: string; global_name?: string | null; avatar?: string | null};
	proxy?: {name: string; avatar_url?: string | null} | null;
	mentions?: ReadonlyArray<{id: string; username: string; global_name?: string | null}>;
	mention_channels?: ReadonlyArray<{id: string; name: string}>;
	attachments?: ReadonlyArray<{id: string; filename: string; size: number; url?: string | null}>;
	stickers?: ReadonlyArray<{id?: string; name: string; animated?: boolean}> | null;
	poll?: SparkcordPoll | null;
	referenced_message?: SparkcordMessage | null;
	message_snapshots?: ReadonlyArray<{content?: string | null; attachments?: ReadonlyArray<{url?: string | null}> | null}> | null;
}

export const contentHash = (content: string) => createHash('sha1').update(content).digest('base64url').slice(0, 12);

export function truncate(text: string, max: number): string {
	return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/** Splits at line ends or spaces where it can. */
export function splitContent(content: string, max: number): Array<string> {
	const parts: Array<string> = [];
	let rest = content;
	while (rest.length > max) {
		const line = rest.lastIndexOf('\n', max);
		const space = rest.lastIndexOf(' ', max);
		const at = line > max / 2 ? line : space > max / 2 ? space : max;
		parts.push(rest.slice(0, at).trimEnd());
		rest = rest.slice(at).trimStart();
	}
	if (rest) parts.push(rest);
	return parts;
}

// ---- Discord to Sparkcord ----

export function discordUserName(user: DiscordUser | undefined, nick?: string | null): string {
	return truncate(nick || user?.global_name || user?.username || 'Unknown', 80);
}

export function discordAvatarUrl(user: DiscordUser | undefined, guildId?: string, memberAvatar?: string | null): string {
	if (user && guildId && memberAvatar) {
		return `${CDN}/guilds/${guildId}/users/${user.id}/avatars/${memberAvatar}.png?size=128`;
	}
	if (user?.avatar) return `${CDN}/avatars/${user.id}/${user.avatar}.png?size=128`;
	const index = /^\d{1,20}$/.test(user?.id ?? '') ? Number((BigInt(user!.id) >> 22n) % 6n) : 0;
	return `${CDN}/embed/avatars/${index}.png`;
}

function quoteLine(name: string, text: string | undefined, link?: string): string {
	const quoted = (text ?? '').replace(/\s+/g, ' ').trim();
	const who = link ? `[**${name}**](<${link}>)` : `**${name}**`;
	return `> ↪ ${who}${quoted ? `: ${truncate(quoted, 80)}` : ''}`;
}

export interface DiscordContext {
	guild: DiscordGuild | undefined;
	/** The Sparkcord channel a Discord channel is linked to, in the same community. */
	linkedChannel: (discordChannelId: string) => string | null;
	/** Whether the reply is shown as a real reply, so no quote is needed. */
	hasReply: boolean;
}

function discordText(text: string, message: DiscordMessage, {guild, linkedChannel}: DiscordContext): string {
	const names = new Map((message.mentions ?? []).map((user) => [user.id, discordUserName(user, user.member?.nick)]));
	return text
		.replace(/<@!?(\d{1,20})>/g, (_, id: string) => {
			const member = guild?.members.get(id);
			return `@${names.get(id) ?? (member ? discordUserName(member.user, member.nick) : 'unknown-user')}`;
		})
		.replace(/<@&(\d{1,20})>/g, (_, id: string) => `@${guild?.roles.get(id)?.name ?? 'unknown-role'}`)
		.replace(/<#(\d{1,20})>/g, (_, id: string) => {
			const linked = linkedChannel(id);
			return linked ? `<#${linked}>` : `#${guild?.channels.get(id)?.name ?? 'unknown-channel'}`;
		});
	// Emojis stay as they are: Sparkcord shows Discord's emojis in linked channels.
}

/**
 * GIFs picked on Discord are links to the GIF's page (Klipy, Tenor), which Discord shows as
 * the GIF. Its preview says where the GIF itself is: that link is what Sparkcord can show.
 */
export function gifLinks(content: string, embeds: ReadonlyArray<DiscordEmbed>): string {
	let text = content;
	for (const embed of embeds) {
		if (embed.type !== 'gifv' || !embed.url) continue;
		const gif = embed.video?.url ?? embed.image?.url ?? embed.thumbnail?.url;
		if (gif && /^https:\/\//.test(gif)) text = text.replaceAll(embed.url, gif);
	}
	return text;
}

export function discordToSparkcord(message: DiscordMessage, context: DiscordContext): string {
	const parts: Array<string> = [];
	if (message.referenced_message && !context.hasReply) {
		const reply = message.referenced_message;
		parts.push(quoteLine(discordUserName(reply.author), discordText(reply.content ?? '', reply, context)));
	}
	const content = message.content ?? '';
	if (content) parts.push(discordText(gifLinks(content, message.embeds ?? []), message, context));
	for (const snapshot of message.message_snapshots ?? []) {
		const forwarded = discordText(snapshot.message.content ?? '', snapshot.message, context);
		// Its files are shown below, as this message's own.
		parts.push(['> *Forwarded*', ...(forwarded ? forwarded.split('\n') : [])].join('\n> '));
	}
	for (const sticker of message.sticker_items ?? []) {
		// 3 is Lottie, an animation format browsers don't show. 4 is a GIF.
		if (sticker.format_type === 3) parts.push(`*Sticker: ${sticker.name}*`);
		else parts.push(`https://media.discordapp.net/stickers/${sticker.id}.${sticker.format_type === 4 ? 'gif' : 'png'}`);
	}
	return truncate(parts.join('\n').trim(), SPARKCORD_MAX_CONTENT);
}

/** Embeds written by bots. Link previews are left out: Sparkcord makes its own. */
export function discordEmbeds(message: DiscordMessage, context: DiscordContext): Array<DiscordEmbed> {
	const text = (value: string | undefined, max: number) =>
		value ? truncate(discordText(value, message, context), max) : undefined;
	return (message.embeds ?? [])
		.filter((embed) => embed.type === undefined || embed.type === 'rich')
		.slice(0, 10)
		.map((embed) => ({
			title: text(embed.title, 256),
			description: text(embed.description, 4096),
			url: embed.url,
			color: embed.color,
			timestamp: embed.timestamp,
			footer: embed.footer ? {text: truncate(embed.footer.text, 2048)} : undefined,
			image: embed.image ? {url: embed.image.url} : undefined,
			thumbnail: embed.thumbnail ? {url: embed.thumbnail.url} : undefined,
			author: embed.author ? {name: truncate(embed.author.name, 256), url: embed.author.url} : undefined,
			fields: embed.fields?.slice(0, 25).map((field) => ({
				name: text(field.name, 256) ?? '​',
				value: text(field.value, 1024) ?? '​',
				inline: field.inline,
			})),
		}));
}

// ---- Sparkcord to Discord ----

export interface SparkcordContext {
	guild: DiscordGuild | undefined;
	/** The Discord channel a Sparkcord channel is linked to, on the same server. */
	linkedChannel: (channelId: string) => string | null;
	replyLink: string | null;
	/** Where this server's emoji and sticker pictures are, for Discord to show. */
	media?: string;
}

export function sparkcordUserName(user: {username: string; global_name?: string | null}, nick?: string | null): string {
	return nick || user.global_name || user.username;
}

/** Discord refuses webhook names with "discord" or "clyde" in them, and longer than 80. */
export function webhookName(name: string): string {
	const allowed = name
		.replace(/discord/gi, (word) => `${word[0]}1${word.slice(2)}`)
		.replace(/clyde/gi, (word) => `${word.slice(0, 2)}1${word.slice(3)}`)
		.trim();
	return truncate(allowed, 80) || 'Unknown';
}

function findMember(guild: DiscordGuild, name: string): DiscordMember | null {
	const wanted = name.toLowerCase();
	let byShownName: DiscordMember | null = null;
	for (const member of guild.members.values()) {
		if (member.user.username.toLowerCase() === wanted) return member;
		if (member.nick?.toLowerCase() === wanted || member.user.global_name?.toLowerCase() === wanted) {
			byShownName ??= member;
		}
	}
	return byShownName;
}

export function sparkcordToDiscord(
	message: SparkcordMessage,
	{guild, linkedChannel, replyLink, media}: SparkcordContext,
): {content: string; mentionedUsers: Array<string>} {
	// Emojis Discord doesn't have, shown below the text as pictures (a webhook can't put them inline).
	const pictures = new Set<string>();
	const names = new Map((message.mentions ?? []).map((user) => [user.id, sparkcordUserName(user)]));
	const channels = new Map((message.mention_channels ?? []).map((channel) => [channel.id, channel.name]));
	const emojis = new Map((guild?.emojis ?? []).map((emoji) => [emoji.name, emoji]));
	const mentionedUsers = new Set<string>();
	const parts: Array<string> = [];
	const reply = message.referenced_message;
	if (reply) {
		const name = reply.proxy?.name ?? sparkcordUserName(reply.author);
		const text = reply.content?.replace(CUSTOM_EMOJI, ':$2:').replace(/<(?:@[!&]?|#)\d{1,20}>/g, '@…');
		parts.push(quoteLine(name, text, replyLink ?? undefined));
	}
	if (message.content) {
		parts.push(
			message.content
				// Sparkcord's own ids first: they would point at other people on Discord.
				.replace(/<@!?(\d{1,20})>/g, (_, id: string) => `@${names.get(id) ?? 'unknown-user'}`)
				.replace(/<@&\d{1,20}>/g, '@role')
				.replace(/<#(\d{1,20})>/g, (_, id: string) => {
					const linked = linkedChannel(id);
					return linked ? `<#${linked}>` : `#${channels.get(id) ?? 'channel'}`;
				})
				.replace(CUSTOM_EMOJI, (_, animated: string, name: string, id: string) => {
					const emoji = emojis.get(name);
					if (emoji) return `<${emoji.animated ? 'a' : ''}:${emoji.name}:${emoji.id}>`;
					if (media && pictures.size < 4) pictures.add(`${media}/emojis/${id}.webp?size=96${animated ? '&animated=true' : ''}`);
					return `:${name}:`;
				})
				// Also when typed by hand: people here see Discord's emojis as :name:.
				.replace(/(?<![<\w]):(\w{2,32}):(?!\d)/g, (whole: string, name: string) => {
					const emoji = emojis.get(name);
					if (!emoji) return whole;
					return `<${emoji.animated ? 'a' : ''}:${emoji.name}:${emoji.id}>`;
				})
				// Names of people on Discord become real mentions there.
				.replace(/(^|[\s(])@([\w.]{2,32})/g, (whole, before: string, name: string) => {
					const member = guild ? findMember(guild, name) : null;
					if (!member) return whole;
					mentionedUsers.add(member.user.id);
					return `${before}<@${member.user.id}>`;
				}),
		);
	}
	for (const snapshot of message.message_snapshots ?? []) {
		const text = (snapshot.content ?? '').replace(CUSTOM_EMOJI, ':$2:').replace(/<(?:@[!&]?|#)\d{1,20}>/g, '@…');
		const files = (snapshot.attachments ?? []).flatMap((file) => (file.url ? [file.url] : []));
		const quoted = [text, ...files].filter(Boolean).join('\n').replaceAll('\n', '\n> ');
		parts.push(`> *Forwarded*\n> ${quoted}`);
	}
	// Stickers and emojis as picture links, which Discord shows as pictures.
	for (const sticker of message.stickers ?? []) {
		parts.push(
			sticker.id && media
				? `${media}/stickers/${sticker.id}.webp?size=160${sticker.animated ? '&animated=true' : ''}`
				: `*Sticker: ${sticker.name}*`,
		);
	}
	parts.push(...pictures);
	return {content: parts.join('\n').trim(), mentionedUsers: [...mentionedUsers]};
}

// ---- Polls ----

const DISCORD_POLL_LIMITS = {question: 300, answer: 55, answers: 10};

function hoursLeft(expiry: string | null | undefined, now: number): number {
	const left = expiry ? Math.round((Date.parse(expiry) - now) / 3_600_000) : MAX_POLL_DURATION_HOURS;
	return Math.min(MAX_POLL_DURATION_HOURS, Math.max(1, left || 1));
}

/** Custom emojis in answers are kept when `findEmoji` knows them on the other side. */
export function convertPoll(
	poll: DiscordPoll | SparkcordPoll,
	findEmoji: (name: string) => string | null,
	now = Date.now(),
): NewPoll {
	const emojiFor = (emoji: PollMedia['emoji']): PollMedia['emoji'] => {
		if (!emoji?.name) return undefined;
		if (!emoji.id) return {name: emoji.name};
		const id = findEmoji(emoji.name);
		return id ? {id, name: emoji.name} : undefined;
	};
	return {
		question: {text: truncate(poll.question.text || '?', DISCORD_POLL_LIMITS.question)},
		answers: poll.answers.slice(0, DISCORD_POLL_LIMITS.answers).map(({poll_media: {text, emoji}}) => ({
			poll_media: {
				// Discord allows answers of only an emoji.
				text: truncate(text || emoji?.name || '?', DISCORD_POLL_LIMITS.answer),
				emoji: emojiFor(emoji),
			},
		})),
		duration: hoursLeft(poll.expiry, now),
		allow_multiselect: poll.allow_multiselect ?? false,
		layout_type: 1,
	};
}

/** For where a real poll can't be made. */
export function pollAsText(poll: DiscordPoll | SparkcordPoll): string {
	const answers = poll.answers.map(({poll_media: {text, emoji}}, index) => {
		const picture = emoji?.name ? (emoji.id ? `:${emoji.name}: ` : `${emoji.name} `) : '';
		return `${index + 1}. ${picture}${text ?? ''}`.trimEnd();
	});
	return [`📊 **${poll.question.text ?? ''}**`, ...answers].join('\n');
}

// ---- Who can see a Discord channel ----

const ADMINISTRATOR = 1n << 3n;
const VIEW_CHANNEL = 1n << 10n;

export function canSeeChannel(guild: DiscordGuild, channelId: string, member: DiscordMember): boolean {
	if (member.user.id === guild.ownerId) return true;
	let permissions = BigInt(guild.roles.get(guild.id)?.permissions ?? 0);
	for (const id of member.roles) permissions |= BigInt(guild.roles.get(id)?.permissions ?? 0);
	if (permissions & ADMINISTRATOR) return true;
	const overwrites = guild.channels.get(channelId)?.permission_overwrites ?? [];
	const apply = (matching: typeof overwrites) => {
		let allow = 0n;
		let deny = 0n;
		for (const overwrite of matching) {
			allow |= BigInt(overwrite.allow);
			deny |= BigInt(overwrite.deny);
		}
		permissions = (permissions & ~deny) | allow;
	};
	apply(overwrites.filter((overwrite) => overwrite.id === guild.id));
	apply(
		overwrites.filter(
			(overwrite) => overwrite.type === 0 && overwrite.id !== guild.id && member.roles.includes(overwrite.id),
		),
	);
	apply(overwrites.filter((overwrite) => overwrite.type === 1 && overwrite.id === member.user.id));
	return (permissions & VIEW_CHANNEL) !== 0n;
}
