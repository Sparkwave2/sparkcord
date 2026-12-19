// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Sparkcord's Discord bridge: files sent on Discord stay on Discord. Sparkcord keeps which
// Discord message they are in and shows them through an address of its own that never
// expires: Discord's own links stop working after a day, so that address asks Discord for a
// new one when needed.

import {createHash} from 'node:crypto';
import {truncate} from '@app/api/discord_bridge/BridgeFormat';
import type {DiscordAttachment, DiscordMessage} from '@app/api/discord_bridge/DiscordTypes';
import {MessageAttachmentFlags} from '@fluxer/constants/src/ChannelConstants';
import type {MessageAttachmentResponse} from '@fluxer/schema/src/domains/message/MessageResponseSchemas';

const DISCORD_FILE_HOSTS = new Set(['cdn.discordapp.com', 'media.discordapp.net']);
const KNOWN_FLAGS = MessageAttachmentFlags.IS_SPOILER | MessageAttachmentFlags.IS_ANIMATED;
const DEFAULT_LINK_SECONDS = 60 * 60;
/** A link is replaced a while before it runs out, so that nothing stops halfway. */
const LINK_MARGIN_SECONDS = 60 * 60;
const MAX_PLACEHOLDER = 1000;

export type BridgeFile = Omit<DiscordAttachment, 'url'>;

/** The files of one message copied from Discord. */
export interface BridgeFiles {
	/** The Sparkcord community, whose bot can read the message. */
	guildId: string;
	discordChannelId: string;
	discordMessageId: string;
	/** What the message says when it has files and no text, for places that can't show files. */
	placeholder: string;
	files: Array<BridgeFile>;
}

/** All files of a message, with the ones of a message forwarded in it. */
export function discordFiles(message: DiscordMessage): Array<DiscordAttachment> {
	const all = [
		...(message.attachments ?? []),
		...(message.message_snapshots ?? []).flatMap((snapshot) => snapshot.message.attachments ?? []),
	];
	return all.filter((file) => isDiscordFileUrl(file.url));
}

export function isDiscordFileUrl(url: string): boolean {
	if (!URL.canParse(url)) return false;
	const {protocol, hostname} = new URL(url);
	return protocol === 'https:' && DISCORD_FILE_HOSTS.has(hostname);
}

export const filePlaceholder = (files: ReadonlyArray<{filename: string}>): string =>
	truncate(files.map((file) => `📎 ${file.filename}`).join('\n'), MAX_PLACEHOLDER);

export function describeFiles(
	message: {guildId: string; discordChannelId: string; discordMessageId: string},
	files: ReadonlyArray<DiscordAttachment>,
): BridgeFiles {
	return {
		...message,
		placeholder: filePlaceholder(files),
		files: files.map((file) => ({
			id: file.id,
			filename: file.filename,
			title: file.title,
			size: file.size,
			description: file.description,
			content_type: file.content_type,
			width: file.width,
			height: file.height,
			duration_secs: file.duration_secs,
			waveform: file.waveform,
			placeholder: file.placeholder,
			flags: file.flags,
		})),
	};
}

/** Files as Sparkcord shows them. `base` is the public address of the API. */
export function fileAttachments(
	sparkcordId: string,
	{files}: BridgeFiles,
	base: string,
): Array<MessageAttachmentResponse> {
	return files.map((file) => {
		const url = `${base.replace(/\/+$/, '')}/sparkcord/discord-files/${sparkcordId}/${file.id}/${encodeURIComponent(file.filename)}`;
		const spoiler = file.filename.startsWith('SPOILER_') ? MessageAttachmentFlags.IS_SPOILER : 0;
		return {
			id: file.id,
			filename: file.filename,
			title: file.title ?? null,
			description: file.description ?? null,
			content_type: file.content_type ?? null,
			// Stands for the file where the app tells files apart; Discord doesn't give a real one.
			content_hash: createHash('sha256').update(`discord:${file.id}`).digest('hex'),
			size: file.size,
			url,
			proxy_url: url,
			width: file.width ?? null,
			height: file.height ?? null,
			placeholder: file.placeholder ?? null,
			flags: ((file.flags ?? 0) & KNOWN_FLAGS) | spoiler,
			nsfw: false,
			duration: file.duration_secs ? Math.max(1, Math.round(file.duration_secs)) : null,
			waveform: file.waveform ?? null,
			expires_at: null,
			expired: null,
		};
	});
}

/** For how long one of Discord's links can be handed out. It carries its own end, in hex. */
export function linkLifetimeSeconds(url: string, now = Date.now()): number {
	const until = new URL(url).searchParams.get('ex');
	if (!until || !/^[0-9a-f]{1,10}$/i.test(until)) return DEFAULT_LINK_SECONDS;
	return Math.max(0, Number.parseInt(until, 16) - Math.floor(now / 1000) - LINK_MARGIN_SECONDS);
}

interface ShownMessage {
	id?: string;
	content?: string | null;
	attachments?: Array<{id?: unknown}> | null;
	message_reference?: {message_id?: string | null} | null;
	message_snapshots?: Array<{content?: string | null; attachments?: Array<{id?: unknown}> | null}> | null;
}

/**
 * Puts the files in a message that is about to be read. New messages come by twice, when
 * they are built and when they are sent out, so files that are already there are left out.
 */
export function withFiles<T extends ShownMessage>(message: T, sparkcordId: string, files: BridgeFiles, base: string): T {
	const ids = new Set<unknown>(files.files.map((file) => file.id));
	const others = (message.attachments ?? []).filter((attachment) => !ids.has(attachment.id));
	return {
		...message,
		content: message.content === files.placeholder ? '' : message.content,
		attachments: [...fileAttachments(sparkcordId, files, base), ...others],
	};
}

/** The same, for a message forwarded from a linked channel to somewhere else on Sparkcord. */
export function withForwardedFiles<T extends ShownMessage>(message: T, files: BridgeFiles, base: string): T {
	const [first, ...rest] = message.message_snapshots ?? [];
	const sourceId = message.message_reference?.message_id;
	if (!first || !sourceId) return message;
	return {...message, message_snapshots: [withFiles(first, sourceId, files, base), ...rest]};
}
