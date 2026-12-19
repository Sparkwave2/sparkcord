// SPDX-License-Identifier: AGPL-3.0-or-later

import {createWebhookID} from '@app/api/BrandedTypes';
import {setBridgeWebhooks} from '@app/api/discord_bridge/BridgeTap';
import {sanitizeCustomEmojis} from '@app/api/utils/EmojiUtils';
import {afterEach, expect, it} from 'vitest';

const content = 'Hi <:orange:585763004495298575> there';
const sanitize = (webhookId: bigint) =>
	sanitizeCustomEmojis({
		content,
		userId: null,
		webhookId: createWebhookID(webhookId),
		guildId: null,
		userRepository: {findUnique: async () => null},
		guildRepository: {getEmoji: async () => null, getEmojiById: async () => null, findUnique: async () => null},
		limitConfigService: {} as never,
	});

afterEach(() => setBridgeWebhooks(() => false));

it("keeps Discord's emojis in messages the bridge copies, and no one else's", async () => {
	setBridgeWebhooks((id) => id === '7');
	expect(await sanitize(7n)).toBe(content);
	expect(await sanitize(8n)).toBe('Hi :orange: there');
});
