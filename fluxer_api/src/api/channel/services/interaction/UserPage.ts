// SPDX-License-Identifier: AGPL-3.0-or-later

import type {UserID} from '@app/api/BrandedTypes';
import {findDiscordPeople} from '@app/api/discord_bridge/BridgeTap';
import type {UserRepository} from '@app/api/user/repositories/UserRepository';
import {mapUserToPartialResponse} from '@app/api/user/UserMappers';
import type {UserPartialResponse} from '@fluxer/schema/src/domains/user/UserResponseSchemas';

export interface UserPage {
	users: Array<UserPartialResponse>;
	has_more: boolean;
	next_after: string | null;
}

export async function buildUserPage(
	userRepository: UserRepository,
	userIds: ReadonlyArray<UserID>,
	limit: number,
): Promise<UserPage> {
	const hasMore = userIds.length > limit;
	const pageIds = hasMore ? userIds.slice(0, limit) : userIds;
	if (pageIds.length === 0) return {users: [], has_more: false, next_after: null};
	const users = await userRepository.listUsers([...pageIds]);
	const usersById = new Map(users.map((user) => [user.id.toString(), user]));
	// Sparkcord: people on Discord react and vote through the bridge.
	const discordPeople = await findDiscordPeople(
		pageIds.map((userId) => userId.toString()).filter((userId) => !usersById.has(userId)),
	);
	return {
		users: pageIds.flatMap((userId): Array<UserPartialResponse> => {
			const id = userId.toString();
			const user = usersById.get(id);
			if (user) return [mapUserToPartialResponse(user)];
			const person = discordPeople.get(id);
			if (!person) return [];
			return [
				{
					id,
					username: person.username,
					discriminator: '0000',
					global_name: person.name,
					avatar: null,
					avatar_color: null,
					flags: 0,
				},
			];
		}),
		has_more: hasMore,
		next_after: hasMore ? pageIds[pageIds.length - 1]!.toString() : null,
	};
}
