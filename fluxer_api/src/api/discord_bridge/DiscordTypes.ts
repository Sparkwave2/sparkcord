// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The parts of Discord's API objects that the bridge reads.

export interface DiscordUser {
	id: string;
	username: string;
	global_name?: string | null;
	avatar?: string | null;
	bot?: boolean;
}

export interface DiscordRole {
	id: string;
	name: string;
	color: number;
	hoist: boolean;
	position: number;
	permissions: string;
}

export interface DiscordChannel {
	id: string;
	type: number;
	name?: string;
	topic?: string | null;
	nsfw?: boolean;
	position?: number;
	parent_id?: string | null;
	permission_overwrites?: Array<{id: string; type: number; allow: string; deny: string}>;
}

export interface DiscordEmoji {
	id: string;
	name: string;
	animated?: boolean;
}

export interface DiscordMember {
	user: DiscordUser;
	nick?: string | null;
	avatar?: string | null;
	roles: Array<string>;
}

export interface DiscordPresence {
	status: string;
	activity: string | null;
}

export interface DiscordGuild {
	id: string;
	name: string;
	icon: string | null;
	ownerId: string;
	roles: Map<string, DiscordRole>;
	channels: Map<string, DiscordChannel>;
	emojis: Array<DiscordEmoji>;
	members: Map<string, DiscordMember>;
	presences: Map<string, DiscordPresence>;
}

export interface DiscordEmbed {
	type?: string;
	title?: string;
	description?: string;
	url?: string;
	color?: number;
	timestamp?: string;
	footer?: {text: string};
	image?: {url: string};
	thumbnail?: {url: string};
	video?: {url: string};
	author?: {name: string; url?: string};
	fields?: Array<{name: string; value: string; inline?: boolean}>;
}

export interface DiscordAttachment {
	id: string;
	filename: string;
	size: number;
	url: string;
	title?: string | null;
	description?: string | null;
	content_type?: string | null;
	width?: number | null;
	height?: number | null;
	duration_secs?: number | null;
	waveform?: string | null;
	/** A tiny blurred version, as a thumbhash. */
	placeholder?: string | null;
	flags?: number;
}

interface DiscordPollMedia {
	text?: string;
	emoji?: {id?: string | null; name?: string | null; animated?: boolean} | null;
}

export interface DiscordPoll {
	question: DiscordPollMedia;
	answers: Array<{answer_id?: number; poll_media: DiscordPollMedia}>;
	expiry?: string | null;
	allow_multiselect?: boolean;
	results?: {is_finalized?: boolean};
}

export interface DiscordReactionEvent {
	user_id: string;
	message_id: string;
	member?: DiscordMember;
	emoji: {id?: string | null; name?: string | null; animated?: boolean};
}

export interface DiscordVoteEvent {
	user_id: string;
	message_id: string;
	answer_id: number;
}

export interface DiscordMessage {
	id: string;
	channel_id: string;
	guild_id?: string;
	type?: number;
	content?: string;
	webhook_id?: string;
	author?: DiscordUser;
	member?: {nick?: string | null; avatar?: string | null};
	mentions?: Array<DiscordUser & {member?: {nick?: string | null}}>;
	attachments?: Array<DiscordAttachment>;
	embeds?: Array<DiscordEmbed>;
	poll?: DiscordPoll | null;
	sticker_items?: Array<{id: string; name: string; format_type: number}>;
	message_reference?: {type?: number; message_id?: string};
	referenced_message?: DiscordMessage | null;
	message_snapshots?: Array<{message: DiscordMessage}>;
}

export const DiscordChannelTypes = {TEXT: 0, CATEGORY: 4, ANNOUNCEMENT: 5} as const;
