// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Sparkcord's Discord bridge: where the gateway service tells the bridge what is going out
// to a community. Kept apart from the bridge, which imports most of the API.

import type {GuildID} from '@app/api/BrandedTypes';

type Listener = (guildId: GuildID, event: string, data: unknown) => void;

const WATCHED = new Set(['MESSAGE_CREATE', 'MESSAGE_UPDATE', 'MESSAGE_DELETE', 'MESSAGE_DELETE_BULK', 'CHANNEL_DELETE']);

let listener: Listener | null = null;

export function setBridgeListener(next: Listener | null): void {
	listener = next;
}

export function tapGuildDispatch(guildId: GuildID, event: string, data: unknown): void {
	if (listener && WATCHED.has(event)) listener(guildId, event, data);
}
