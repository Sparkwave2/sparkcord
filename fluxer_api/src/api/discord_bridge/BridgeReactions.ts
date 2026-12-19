// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Sparkcord's Discord bridge: reactions and poll votes by people on Discord. They are kept
// next to Sparkcord's own, under the person's Discord id, so both are counted together.

import {
	type ChannelID,
	createChannelID,
	createEmojiID,
	createMessageID,
	createUserID,
	type GuildID,
	type MessageID,
} from '@app/api/BrandedTypes';
import type {ReactionEmojiKey} from '@app/api/channel/repositories/MessageInteractionRepository';
import {dispatchChannelEvent} from '@app/api/channel/services/ChannelGatewayDispatch';
import {
	type BridgePerson,
	discordEmojis,
	discordPeople,
	markDiscordEmoji,
	savePerson,
} from '@app/api/discord_bridge/BridgeStore';
import type {DiscordReactionEvent} from '@app/api/discord_bridge/DiscordTypes';
import type {MessageReaction} from '@app/api/models/MessageReaction';
import {getWorkerDependencies} from '@app/api/worker/WorkerContext';
import {MAX_REACTIONS_PER_MESSAGE} from '@fluxer/constants/src/LimitConstants';
import {isValidSingleUnicodeEmoji} from '@fluxer/schema/src/primitives/EmojiValidators';

type ReactionEmoji = DiscordReactionEvent['emoji'];

interface Target {
	channelId: ChannelID;
	messageId: MessageID;
}

const target = (channelId: string, messageId: string): Target => ({
	channelId: createChannelID(BigInt(channelId)),
	messageId: createMessageID(BigInt(messageId)),
});
const reactions = () => getWorkerDependencies().channelRepository.messageInteractions;
/** The same emoji can be written with or without this invisible "show as a picture" mark. */
const plain = (emoji: string) => emoji.replaceAll('\uFE0F', '');
const storedId = (reaction: MessageReaction) => (reaction.emojiId ? reaction.emojiId.toString() : null);
const keyOf = (reaction: MessageReaction): ReactionEmojiKey =>
	reaction.emojiId ? {id: reaction.emojiId} : {name: reaction.emojiName};

function isSame(reaction: MessageReaction, emoji: ReactionEmoji): boolean {
	const id = storedId(reaction);
	// An emoji both sides have under one name counts as one, whichever side's it is.
	if (emoji.id) return id !== null && (id === emoji.id || reaction.emojiName === emoji.name);
	return id === null && plain(reaction.emojiName) === plain(emoji.name ?? '');
}

async function dispatch(
	{channelId, messageId}: Target,
	event: 'MESSAGE_REACTION_ADD' | 'MESSAGE_REACTION_REMOVE',
	userId: string,
	emoji: {id?: string; name: string; animated?: boolean; discord?: boolean},
): Promise<void> {
	const {channelRepository, gatewayService} = getWorkerDependencies();
	const channel = await channelRepository.channelData.findUnique(channelId);
	if (!channel) return;
	await dispatchChannelEvent({
		gatewayService,
		channel,
		event,
		data: {
			channel_id: channelId.toString(),
			message_id: messageId.toString(),
			emoji,
			user_id: userId,
			// Tells the bridge not to send it back.
			from_discord: true,
		},
	});
}

/** Which emoji a new reaction gets here: this community's own by that name, or Discord's. */
async function chooseEmoji(guildId: GuildID, emoji: ReactionEmoji) {
	const name = emoji.name ?? '';
	if (!emoji.id) return isValidSingleUnicodeEmoji(name) ? {name} : null;
	if (!name) return null;
	const own = (await getWorkerDependencies().guildRepository.listEmojis(guildId)).find((other) => other.name === name);
	if (own) return {id: own.id.toString(), name, animated: own.isAnimated};
	await markDiscordEmoji(emoji.id);
	return {id: emoji.id, name, animated: emoji.animated ?? false, discord: true};
}

export async function addDiscordReaction(params: {
	guildId: GuildID;
	channelId: string;
	messageId: string;
	event: DiscordReactionEvent;
	person: BridgePerson;
}): Promise<void> {
	const {event, guildId} = params;
	const at = target(params.channelId, params.messageId);
	if (!(await getWorkerDependencies().channelRepository.messages.getMessage(at.channelId, at.messageId))) return;
	const present = await reactions().listMessageReactions(at.channelId, at.messageId);
	const same = present.filter((reaction) => isSame(reaction, event.emoji));
	if (same.some((reaction) => reaction.userId.toString() === event.user_id)) return;
	let emoji: {id?: string; name: string; animated?: boolean; discord?: boolean} | null;
	const [first] = same;
	if (first) {
		const id = storedId(first);
		emoji = {name: first.emojiName};
		if (id) {
			const discord = (await discordEmojis([id])).has(id);
			emoji = {id, name: first.emojiName, animated: first.isEmojiAnimated, ...(discord ? {discord} : {})};
		}
	} else {
		const kinds = new Set(present.map((reaction) => `${storedId(reaction) ?? ''}:${reaction.emojiName}`));
		if (kinds.size >= MAX_REACTIONS_PER_MESSAGE) return;
		emoji = await chooseEmoji(guildId, event.emoji);
	}
	if (!emoji) return;
	await savePerson(event.user_id, params.person);
	await reactions().addReaction(
		at.channelId,
		at.messageId,
		createUserID(BigInt(event.user_id)),
		emoji.name,
		emoji.id ? createEmojiID(BigInt(emoji.id)) : undefined,
		emoji.animated ?? false,
	);
	await dispatch(at, 'MESSAGE_REACTION_ADD', event.user_id, emoji);
}

/** Takes away reactions made on Discord: one person's, all of one emoji, or all of them. */
export async function removeDiscordReactions(params: {
	channelId: string;
	messageId: string;
	userId?: string;
	emoji?: ReactionEmoji;
}): Promise<void> {
	const at = target(params.channelId, params.messageId);
	const matching = (await reactions().listMessageReactions(at.channelId, at.messageId)).filter(
		(reaction) =>
			(params.userId === undefined || reaction.userId.toString() === params.userId) &&
			(params.emoji === undefined || isSame(reaction, params.emoji)),
	);
	const people = await discordPeople([...new Set(matching.map((reaction) => reaction.userId.toString()))]);
	for (const reaction of matching) {
		const userId = reaction.userId.toString();
		if (!people.has(userId)) continue;
		if (!(await reactions().removeReaction(at.channelId, at.messageId, reaction.userId, keyOf(reaction)))) continue;
		const id = storedId(reaction);
		await dispatch(at, 'MESSAGE_REACTION_REMOVE', userId, {
			...(id ? {id} : {}),
			name: reaction.emojiName,
			animated: reaction.isEmojiAnimated,
		});
	}
}

/** Whether somebody on Sparkcord itself still has this reaction. */
export async function hasSparkcordReaction(
	channelId: string,
	messageId: string,
	emoji: {id?: string | null; name?: string | null},
): Promise<boolean> {
	const at = target(channelId, messageId);
	const key: ReactionEmojiKey = emoji.id ? {id: createEmojiID(BigInt(emoji.id))} : {name: emoji.name ?? ''};
	const users = (await reactions().listReactionUsers(at.channelId, at.messageId, key, 200)).map((reaction) =>
		reaction.userId.toString(),
	);
	const people = await discordPeople(users);
	return users.some((id) => !people.has(id));
}
