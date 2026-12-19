// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Sparkcord's Discord bridge: where the gateway service tells the bridge what is going out
// to a community, and where messages get the bridge's touch before they go out or are read.
// Kept apart from the bridge, which imports most of the API.

import type {GuildID} from '@app/api/BrandedTypes';

type Listener = (guildId: GuildID, event: string, data: unknown) => void;
type Rewriter = <T>(messages: Array<T>) => Promise<Array<T>>;

type People = (userIds: Array<string>) => Promise<Map<string, {name: string; username: string}>>;

const WATCHED = new Set([
	'MESSAGE_CREATE',
	'MESSAGE_UPDATE',
	'MESSAGE_DELETE',
	'MESSAGE_DELETE_BULK',
	'MESSAGE_REACTION_ADD',
	'MESSAGE_REACTION_REMOVE',
	'CHANNEL_DELETE',
]);

let listener: Listener | null = null;
let rewriter: Rewriter | null = null;
let people: People | null = null;
let ownsWebhook: (webhookId: string) => boolean = () => false;

export function setBridgeListener(next: Listener | null, nextRewriter: Rewriter | null = null): void {
	listener = next;
	rewriter = nextRewriter;
}

export function setBridgeWebhooks(check: (webhookId: string) => boolean): void {
	ownsWebhook = check;
}

export function setBridgePeople(next: People | null): void {
	people = next;
}

/** Who these ids are on Discord, for reactions and votes copied from there. */
export async function findDiscordPeople(userIds: Array<string>): ReturnType<People> {
	if (!people || userIds.length === 0) return new Map();
	return people(userIds).catch(() => new Map());
}

/** Messages copied from Discord keep Discord's emojis, which this server doesn't know. */
export function isBridgeWebhook(webhookId: bigint): boolean {
	return ownsWebhook(webhookId.toString());
}

export function tapGuildDispatch(guildId: GuildID, event: string, data: unknown): void {
	if (listener && WATCHED.has(event)) listener(guildId, event, data);
}

/** Copies of messages from Discord: only the ones Discord's bots wrote are shown as bots. */
export async function rewriteBridgeMessages<T>(messages: Array<T>): Promise<Array<T>> {
	if (!rewriter || messages.length === 0) return messages;
	try {
		return await rewriter(messages);
	} catch {
		return messages;
	}
}

export async function rewriteGuildDispatch(event: string, data: unknown): Promise<unknown> {
	if (event !== 'MESSAGE_CREATE' && event !== 'MESSAGE_UPDATE') return data;
	const [rewritten] = await rewriteBridgeMessages([data]);
	return rewritten;
}
