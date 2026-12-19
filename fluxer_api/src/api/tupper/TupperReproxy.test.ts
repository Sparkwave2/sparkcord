// SPDX-License-Identifier: AGPL-3.0-or-later

import type {ChannelID, MessageID, UserID} from '@app/api/BrandedTypes';
import type {TupperRepository} from '@app/api/tupper/TupperRepository';
import {TupperService} from '@app/api/tupper/TupperService';
import type {TupperMessageRow, TupperRow, TupperSettingsRow} from '@app/api/tupper/TupperTables';
import {describe, expect, it} from 'vitest';

const USER = 1n as UserID;
const CHANNEL = 5n as ChannelID;
const MESSAGE = 6n as MessageID;

function tupper(id: bigint, prefix: string, keepProxy = false): TupperRow {
	return {
		user_id: USER,
		tupper_id: id,
		name: `T${id}`,
		display_name: null,
		avatar_url: null,
		proxy_tags: JSON.stringify([{prefix, suffix: null}]),
		keep_proxy: keepProxy,
		description: null,
		pronouns: null,
		color: null,
		birthday: null,
		tag: null,
		external_id: null,
		import_source: null,
		position: 0,
		created_at: new Date(0),
		updated_at: new Date(0),
	};
}

function reproxy(content: string, options: {enabled?: boolean; sentAs?: bigint} = {}) {
	const settings: TupperSettingsRow = {
		user_id: USER,
		system_name: null,
		system_tag: null,
		proxy_enabled: options.enabled ?? true,
		// Autoproxy is on, to show that edits don't use it.
		autoproxy_mode: 'front',
		autoproxy_tupper_id: 10n,
		latch_tupper_id: null,
		updated_at: new Date(0),
	};
	const repo = {
		getSettings: async () => settings,
		listByUser: async () => [tupper(10n, 'a:'), tupper(11n, 'b:'), tupper(12n, 'k:', true)],
		findMessages: async () => (options.sentAs ? [{tupper_id: options.sentAs} as TupperMessageRow] : []),
	} as unknown as TupperRepository;
	return new TupperService(repo)
		.resolveReproxy({userId: USER, channelId: CHANNEL, messageId: MESSAGE, content, hasAttachments: false})
		.then((result) => (result ? {id: result.tupper.tupper_id, content: result.content} : null));
}

describe('reproxying by editing', () => {
	it('takes the tags out and picks the tupper', async () => {
		expect(await reproxy('a: hello')).toEqual({id: 10n, content: 'hello'});
	});

	it('switches a proxied message to another tupper', async () => {
		expect(await reproxy('b: hello', {sentAs: 10n})).toEqual({id: 11n, content: 'hello'});
	});

	it('leaves edits without tags alone, also with autoproxy on', async () => {
		expect(await reproxy('hello')).toBeNull();
	});

	it('respects the backslash escape and the proxying switch', async () => {
		expect(await reproxy('\\a: hello')).toBeNull();
		expect(await reproxy('a: hello', {enabled: false})).toBeNull();
	});

	it('treats kept tags as a new choice only for another tupper', async () => {
		expect(await reproxy('k: hello', {sentAs: 12n})).toBeNull();
		expect(await reproxy('k: hello', {sentAs: 10n})).toEqual({id: 12n, content: 'k: hello'});
	});
});
