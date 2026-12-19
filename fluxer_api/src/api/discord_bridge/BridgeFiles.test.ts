// SPDX-License-Identifier: AGPL-3.0-or-later

import {
	describeFiles,
	discordFiles,
	linkLifetimeSeconds,
	withFiles,
	withForwardedFiles,
} from '@app/api/discord_bridge/BridgeFiles';
import {convertPoll, pollAsText} from '@app/api/discord_bridge/BridgeFormat';
import {describe, expect, it} from 'vitest';

const where = {guildId: '1', discordChannelId: '20', discordMessageId: '2'};
const cat = {id: '70', filename: 'my cat.png', size: 5, url: 'https://cdn.discordapp.com/attachments/20/70/cat.png?ex=1'};
const base = 'https://sparkcord.example/api';

describe('files that stay on Discord', () => {
	it('finds files, forwarded ones too, but only on Discord', () => {
		const message = {
			id: '2',
			channel_id: '20',
			attachments: [cat, {...cat, id: '71', url: 'https://evil.example/x.png'}, {...cat, id: '72', url: 'nonsense'}],
			message_snapshots: [{message: {id: '3', channel_id: '9', attachments: [{...cat, id: '73'}]}}],
		};
		expect(discordFiles(message).map((file) => file.id)).toEqual(['70', '73']);
	});

	it('shows them through an address of this server and hides the placeholder', () => {
		const files = describeFiles(where, [cat]);
		expect(JSON.stringify(files)).not.toContain('cdn.discordapp.com');
		const shown = withFiles({id: '5', content: '📎 my cat.png'}, '5', files, base);
		expect(shown.content).toBe('');
		expect(shown).toMatchObject({
			attachments: [{id: '70', url: `${base}/sparkcord/discord-files/5/70/my%20cat.png`, expires_at: null}],
		});
		expect(withFiles({content: 'look'}, '5', files, base).content).toBe('look');
	});

	it('shows them in messages forwarded on Sparkcord', () => {
		const message = {message_reference: {message_id: '5'}, message_snapshots: [{content: '📎 my cat.png'}]};
		expect(withForwardedFiles(message, describeFiles(where, [cat]), base).message_snapshots).toMatchObject([
			{content: '', attachments: [{url: `${base}/sparkcord/discord-files/5/70/my%20cat.png`}]},
		]);
	});

	it('shows each file once when a message passes through twice, as live messages do', () => {
		const files = describeFiles(where, [cat]);
		const own = {id: '90'};
		const once = withFiles({id: '5', content: '📎 my cat.png', attachments: [own]}, '5', files, base);
		expect(withFiles(once, '5', files, base)).toEqual(once);
		expect(once.attachments).toHaveLength(2);
		const forward = {message_reference: {message_id: '5'}, message_snapshots: [{content: ''}]};
		const forwarded = withForwardedFiles(forward, files, base);
		expect(withForwardedFiles(forwarded, files, base)).toEqual(forwarded);
	});

	it('keeps a link until an hour before it runs out', () => {
		const now = 1_700_000_000_000;
		const url = `https://cdn.discordapp.com/a?ex=${(1_700_000_000 + 7200).toString(16)}`;
		expect(linkLifetimeSeconds(url, now)).toBe(3600);
		expect(linkLifetimeSeconds(url, now + 7_200_000)).toBe(0);
	});
});

describe('polls', () => {
	const poll = {
		question: {text: 'Tea?'},
		answers: [
			{poll_media: {text: 'Yes', emoji: {id: '300', name: 'wave'}}},
			{poll_media: {text: 'No', emoji: {id: null, name: '❌'}}},
			{poll_media: {emoji: {id: '301', name: 'gone'}}},
		],
		expiry: '2026-01-02T00:00:00Z',
	};

	it('makes the same poll on the other side', () => {
		const now = Date.parse('2026-01-01T00:00:01Z');
		expect(convertPoll(poll, (name) => (name === 'wave' ? '9' : null), now)).toEqual({
			question: {text: 'Tea?'},
			answers: [
				{poll_media: {text: 'Yes', emoji: {id: '9', name: 'wave'}}},
				{poll_media: {text: 'No', emoji: {name: '❌'}}},
				{poll_media: {text: 'gone', emoji: undefined}},
			],
			duration: 24,
			allow_multiselect: false,
			layout_type: 1,
		});
	});

	it('can be written out', () => {
		expect(pollAsText(poll)).toBe('📊 **Tea?**\n1. :wave: Yes\n2. ❌ No\n3. :gone:');
	});
});
