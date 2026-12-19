// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Sparkcord's Discord bridge: what is kept. Per community: the bot token (encrypted) and
// the linked channels. Per mirrored message: which message it is on the other side, for a
// month, so edits, deletions and replies can follow.

import {createCipheriv, createDecipheriv, createHmac, randomBytes} from 'node:crypto';
import {Config} from '@app/api/Config';
import type {BridgeFiles} from '@app/api/discord_bridge/BridgeFiles';
import {getKVClient} from '@app/api/middleware/ServiceRegistry';

export interface BridgeLink {
	/** The Sparkcord channel. */
	channelId: string;
	webhookId: string;
	webhookToken: string;
	discordGuildId: string;
	discordChannelId: string;
	discordWebhookId: string;
	discordWebhookToken: string;
}

export interface BridgeConfig {
	guildId: string;
	token: string;
	botId: string;
	botName: string;
	/** Sparkcord category per Discord server, for the channels made by the bridge. */
	categories: Record<string, string>;
	links: Array<BridgeLink>;
}

/** The other side of a message. `from` is the side it was written on. */
export interface Mirror {
	ids: Array<string>;
	from: 'discord' | 'sparkcord';
	hash: string;
}

const GUILDS_KEY = 'sparkcord:bridge:guilds';
const MIRROR_TTL_SECONDS = 30 * 24 * 60 * 60;
const CIPHER = 'aes-256-gcm';

const deriveKey = () =>
	createHmac('sha256', Config.auth.connectionInitiationSecret).update('sparkcord.discord-bridge.v1').digest();

export function sealToken(token: string): string {
	const iv = randomBytes(12);
	const cipher = createCipheriv(CIPHER, deriveKey(), iv);
	const sealed = Buffer.concat([cipher.update(token, 'utf8'), cipher.final()]);
	return Buffer.concat([iv, cipher.getAuthTag(), sealed]).toString('base64url');
}

export function openToken(sealed: string): string {
	const bytes = Buffer.from(sealed, 'base64url');
	const decipher = createDecipheriv(CIPHER, deriveKey(), bytes.subarray(0, 12));
	decipher.setAuthTag(bytes.subarray(12, 28));
	return Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString('utf8');
}

export async function loadConfigs(): Promise<Array<BridgeConfig>> {
	const stored = await getKVClient().hgetall(GUILDS_KEY);
	return Object.values(stored).map((value) => {
		const config = JSON.parse(value) as BridgeConfig;
		return {...config, token: openToken(config.token)};
	});
}

export async function saveConfig(config: BridgeConfig): Promise<void> {
	await getKVClient().hset(
		GUILDS_KEY,
		config.guildId,
		JSON.stringify({...config, token: sealToken(config.token)}),
	);
}

export async function deleteConfig(guildId: string): Promise<void> {
	await getKVClient().hdel(GUILDS_KEY, guildId);
}

// A Discord channel can be linked to several communities, so its messages are kept per
// Sparkcord channel.
const discordKey = (channelId: string, messageId: string) => `sparkcord:bridge:d:${channelId}:${messageId}`;
const sparkcordKey = (messageId: string) => `sparkcord:bridge:s:${messageId}`;

async function read(key: string): Promise<Mirror | null> {
	const value = await getKVClient().get(key);
	return value ? (JSON.parse(value) as Mirror) : null;
}

export const mirrorOfDiscord = (channelId: string, messageId: string) => read(discordKey(channelId, messageId));
export const mirrorOfSparkcord = (messageId: string) => read(sparkcordKey(messageId));

export async function saveMirror(params: {
	channelId: string;
	from: Mirror['from'];
	discordIds: Array<string>;
	sparkcordId: string;
	hash: string;
}): Promise<void> {
	const {channelId, from, discordIds, sparkcordId, hash} = params;
	const pipeline = getKVClient().pipeline();
	pipeline.setex(
		sparkcordKey(sparkcordId),
		MIRROR_TTL_SECONDS,
		JSON.stringify({ids: discordIds, from, hash} satisfies Mirror),
	);
	for (const id of discordIds) {
		pipeline.setex(
			discordKey(channelId, id),
			MIRROR_TTL_SECONDS,
			JSON.stringify({ids: [sparkcordId], from, hash} satisfies Mirror),
		);
	}
	await pipeline.exec();
}

/** Messages that one of Discord's bots wrote. Kept for good: bots are shown as bots. */
const botKey = (messageId: string) => `sparkcord:bridge:b:${messageId}`;

export async function markBotMessage(sparkcordId: string): Promise<void> {
	await getKVClient().set(botKey(sparkcordId), '1');
}

export async function botMessages(sparkcordIds: Array<string>): Promise<Set<string>> {
	if (sparkcordIds.length === 0) return new Set();
	const values = await getKVClient().mget(...sparkcordIds.map(botKey));
	return new Set(sparkcordIds.filter((_, index) => values[index] != null));
}

export async function deleteMirror(channelId: string, discordIds: Array<string>, sparkcordId: string): Promise<void> {
	await getKVClient().del(sparkcordKey(sparkcordId), ...discordIds.map((id) => discordKey(channelId, id)));
}

// ---- Files that stay on Discord. Kept for as long as the message is. ----

const filesKey = (messageId: string) => `sparkcord:bridge:f:${messageId}`;
const linkKey = (fileId: string) => `sparkcord:bridge:u:${fileId}`;

export async function saveFiles(sparkcordId: string, files: BridgeFiles): Promise<void> {
	await getKVClient().set(filesKey(sparkcordId), JSON.stringify(files));
}

export async function filesOf(sparkcordIds: Array<string>): Promise<Map<string, BridgeFiles>> {
	const found = new Map<string, BridgeFiles>();
	if (sparkcordIds.length === 0) return found;
	const values = await getKVClient().mget(...sparkcordIds.map(filesKey));
	for (const [index, value] of values.entries()) if (value) found.set(sparkcordIds[index]!, JSON.parse(value));
	return found;
}

/** Discord's current link to a file, until it runs out. */
export const savedLink = (fileId: string) => getKVClient().get(linkKey(fileId));

export async function saveLink(fileId: string, url: string, seconds: number): Promise<void> {
	if (seconds > 0) await getKVClient().setex(linkKey(fileId), seconds, url);
}

export async function forgetMessage(sparkcordId: string): Promise<void> {
	await getKVClient().del(filesKey(sparkcordId), botKey(sparkcordId));
}

// ---- People and emojis of Discord in reactions and votes, which carry only an id. ----

export interface BridgePerson {
	name: string;
	username: string;
}

const personKey = (userId: string) => `sparkcord:bridge:p:${userId}`;
const emojiKey = (emojiId: string) => `sparkcord:bridge:e:${emojiId}`;

export async function savePerson(userId: string, person: BridgePerson): Promise<void> {
	await getKVClient().set(personKey(userId), JSON.stringify(person));
}

export async function discordPeople(userIds: Array<string>): Promise<Map<string, BridgePerson>> {
	const found = new Map<string, BridgePerson>();
	if (userIds.length === 0) return found;
	const values = await getKVClient().mget(...userIds.map(personKey));
	for (const [index, value] of values.entries()) if (value) found.set(userIds[index]!, JSON.parse(value));
	return found;
}

export async function markDiscordEmoji(emojiId: string): Promise<void> {
	await getKVClient().set(emojiKey(emojiId), '1');
}

export async function discordEmojis(emojiIds: Array<string>): Promise<Set<string>> {
	if (emojiIds.length === 0) return new Set();
	const values = await getKVClient().mget(...emojiIds.map(emojiKey));
	return new Set(emojiIds.filter((_, index) => values[index] != null));
}
