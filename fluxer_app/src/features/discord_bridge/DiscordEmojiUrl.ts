// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Sparkcord: Discord's emojis in linked channels, shown through this server.

import RuntimeConfig from '@app/features/app/state/RuntimeConfig';

export const discordEmojiURL = (id: string, animated: boolean): string =>
	`${RuntimeConfig.apiEndpoint}/v${RuntimeConfig.apiCodeVersion}/sparkcord/discord-emojis/${id}${animated ? '.gif' : ''}`;
