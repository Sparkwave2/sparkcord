// SPDX-License-Identifier: AGPL-3.0-or-later

import type {TestAccount} from '@app/api/auth/tests/AuthTestUtils';
import {createTestAccount} from '@app/api/auth/tests/AuthTestUtils';
import {createDmChannel, createFriendship, sendChannelMessage} from '@app/api/channel/tests/ChannelTestUtils';
import type {ApiTestHarness} from '@app/api/test/ApiTestHarness';
import {createApiTestHarness} from '@app/api/test/ApiTestHarness';
import {createBuilder} from '@app/api/test/TestRequestBuilder';
import {getTupperService, type TupperResponse} from '@app/api/tupper/TupperService';
import {afterAll, beforeAll, beforeEach, describe, expect, it} from 'vitest';

describe('mentioning tuppers', () => {
	let harness: ApiTestHarness;
	let alice: TestAccount;
	let bob: TestAccount;
	let channelId: string;
	let kato: TupperResponse;

	beforeAll(async () => {
		harness = await createApiTestHarness();
	});

	beforeEach(async () => {
		await harness.reset();
		alice = await createTestAccount(harness);
		bob = await createTestAccount(harness);
		await createFriendship(harness, alice, bob);
		channelId = (await createDmChannel(harness, alice.token, bob.userId)).id;
		kato = await createBuilder<TupperResponse>(harness, alice.token)
			.post('/users/@me/tuppers')
			.body({name: 'Kato', proxy_tags: [{prefix: 'K:', suffix: null}]})
			.execute();
	});

	afterAll(async () => {
		await harness.shutdown();
	});

	it('pings the account the tupper belongs to, and names the tupper', async () => {
		const sent = await sendChannelMessage(harness, bob.token, channelId, `hi <@${kato.id}>`);
		expect(sent.mentions?.map((user) => user.id)).toEqual([alice.userId]);

		const [shown] = await getTupperService().enrichResponses([sent]);
		expect(shown!.mentions.map((user) => [user.id, user.username])).toEqual([
			[alice.userId, expect.any(String)],
			[kato.id, 'Kato'],
		]);
		expect(shown!.mention_tuppers).toMatchObject([{id: kato.id, user_id: alice.userId, name: 'Kato'}]);
	});

	it('uses the new name after a rename', async () => {
		await createBuilder(harness, alice.token).patch(`/users/@me/tuppers/${kato.id}`).body({name: 'Kit'}).execute();
		const sent = await sendChannelMessage(harness, bob.token, channelId, `<@${kato.id}>`);
		const [shown] = await getTupperService().enrichResponses([sent]);
		expect(shown!.mention_tuppers?.[0]?.name).toBe('Kit');
	});

	it('leaves messages without tupper mentions alone', async () => {
		const sent = await sendChannelMessage(harness, bob.token, channelId, `<@${alice.userId}> and <@123456789>`);
		expect(sent.mentions?.map((user) => user.id)).toEqual([alice.userId]);
		const [shown] = await getTupperService().enrichResponses([sent]);
		expect(shown).toBe(sent);
	});
});
