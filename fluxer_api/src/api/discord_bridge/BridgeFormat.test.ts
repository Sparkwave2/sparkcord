// SPDX-License-Identifier: AGPL-3.0-or-later

import {
	canSeeChannel,
	discordToSparkcord,
	type SparkcordMessage,
	sparkcordToDiscord,
	splitContent,
	webhookName,
} from '@app/api/discord_bridge/BridgeFormat';
import type {DiscordGuild, DiscordMember, DiscordMessage} from '@app/api/discord_bridge/DiscordTypes';
import {describe, expect, it} from 'vitest';

const ana: DiscordMember = {user: {id: '50', username: 'ana', global_name: 'Ana'}, nick: 'Ana Banana', roles: ['7']};
const guild: DiscordGuild = {
	id: '1',
	name: 'Server',
	icon: null,
	ownerId: '99',
	roles: new Map([
		['1', {id: '1', name: '@everyone', color: 0, hoist: false, position: 0, permissions: String(1 << 10)}],
		['7', {id: '7', name: 'mods', color: 0, hoist: true, position: 1, permissions: '0'}],
	]),
	channels: new Map([
		['20', {id: '20', type: 0, name: 'general'}],
		[
			'21',
			{id: '21', type: 0, name: 'mods', permission_overwrites: [{id: '1', type: 0, allow: '0', deny: String(1 << 10)}]},
		],
		[
			'22',
			{
				id: '22',
				type: 0,
				name: 'mods2',
				permission_overwrites: [
					{id: '1', type: 0, allow: '0', deny: String(1 << 10)},
					{id: '7', type: 0, allow: String(1 << 10), deny: '0'},
				],
			},
		],
	]),
	emojis: [{id: '300', name: 'wave', animated: true}],
	members: new Map([['50', ana]]),
	presences: new Map(),
};

const fromDiscord = (message: Partial<DiscordMessage>, hasReply = false) =>
	discordToSparkcord(
		{id: '2', channel_id: '20', ...message},
		{guild, hasReply, linkedChannel: (id) => (id === '20' ? '900' : null)},
	);

const fromSparkcord = (message: Partial<SparkcordMessage>, replyLink: string | null = null) =>
	sparkcordToDiscord(
		{id: '2', channel_id: '900', author: {id: '3', username: 'kai'}, ...message},
		{guild, replyLink, linkedChannel: (id) => (id === '900' ? '20' : null), media: 'https://m'},
	);

describe('discordToSparkcord', () => {
	it('writes out mentions and emojis, and points at linked channels', () => {
		expect(fromDiscord({content: 'hi <@50> <@!404> <@&7> <#20> <#21> <:cat:5>'})).toBe(
			'hi @Ana Banana @unknown-user @mods <#900> #mods <:cat:5>',
		);
	});

	it('keeps custom emojis, which Sparkcord shows in linked channels', () => {
		expect(fromDiscord({content: '<a:cat:5>'})).toBe('<a:cat:5>');
	});

	it('shows the GIF itself instead of its page', () => {
		const embeds = [{type: 'gifv', url: 'https://klipy.com/gifs/cat', video: {url: 'https://static.klipy.com/cat.mp4'}}];
		expect(fromDiscord({content: 'https://klipy.com/gifs/cat', embeds})).toBe('https://static.klipy.com/cat.mp4');
	});

	it('quotes a reply only when it can not be a real one', () => {
		const reply = {content: 'yes', referenced_message: {id: '1', channel_id: '20', author: ana.user, content: 'ok?'}};
		expect(fromDiscord(reply)).toBe('> ↪ **Ana**: ok?\nyes');
		expect(fromDiscord(reply, true)).toBe('yes');
	});
});

describe('sparkcordToDiscord', () => {
	it('never lets a Sparkcord id ping someone on Discord', () => {
		const result = fromSparkcord({content: '<@50> <@&7>', mentions: [{id: '50', username: 'someone.else'}]});
		expect(result).toEqual({content: '@someone.else @role', mentionedUsers: []});
	});

	it('turns the names of people on Discord into mentions', () => {
		expect(fromSparkcord({content: 'hey @ana and @nobody, mail me@ana'})).toEqual({
			content: 'hey <@50> and @nobody, mail me@ana',
			mentionedUsers: ['50'],
		});
	});

	it('uses the emoji with the same name, and linked channels', () => {
		expect(fromSparkcord({content: '<:wave:1> :wave: <:other:2> <#900> 12:30:45'}).content).toBe(
			'<a:wave:300> <a:wave:300> :other: <#20> 12:30:45\nhttps://m/emojis/2.webp?size=96',
		);
	});

	it('quotes forwarded messages', () => {
		const message_snapshots = [{content: 'look\nhere', attachments: [{url: 'https://f/x.png'}]}];
		expect(fromSparkcord({message_snapshots}).content).toBe('> *Forwarded*\n> look\n> here\n> https://f/x.png');
	});

	it('sends stickers as pictures', () => {
		expect(fromSparkcord({stickers: [{id: '9', name: 'hi', animated: true}]}).content).toBe(
			'https://m/stickers/9.webp?size=160&animated=true',
		);
	});

	it('links the message that is replied to', () => {
		const referenced_message = {id: '1', channel_id: '900', author: {id: '4', username: 'bo'}, content: 'a\nb'};
		expect(fromSparkcord({content: 'c', referenced_message}, 'https://x').content).toBe(
			'> ↪ [**bo**](<https://x>): a b\nc',
		);
	});
});

describe('canSeeChannel', () => {
	it('follows roles and channel overwrites', () => {
		const plain: DiscordMember = {user: {id: '51', username: 'bo'}, roles: []};
		expect(canSeeChannel(guild, '20', plain)).toBe(true);
		expect(canSeeChannel(guild, '21', ana)).toBe(false);
		expect(canSeeChannel(guild, '22', ana)).toBe(true);
		expect(canSeeChannel(guild, '22', plain)).toBe(false);
		expect(canSeeChannel(guild, '21', {user: {id: '99', username: 'owner'}, roles: []})).toBe(true);
	});
});

describe('limits', () => {
	it('splits long messages at spaces and loses nothing', () => {
		const text = 'word '.repeat(900).trim();
		const parts = splitContent(text, 2000);
		expect(parts.every((part) => part.length <= 2000)).toBe(true);
		expect(parts.join(' ')).toBe(text);
	});

	it('avoids names that Discord refuses', () => {
		expect(webhookName('Clyde of Discord')).toBe('Cl1de of D1scord');
		expect(webhookName('  ')).toBe('Unknown');
	});
});
