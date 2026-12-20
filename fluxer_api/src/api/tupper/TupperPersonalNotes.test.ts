// SPDX-License-Identifier: AGPL-3.0-or-later

import type {TestAccount} from '@app/api/auth/tests/AuthTestUtils';
import {createTestAccount} from '@app/api/auth/tests/AuthTestUtils';
import {sendChannelMessage} from '@app/api/channel/tests/ChannelTestUtils';
import type {ApiTestHarness} from '@app/api/test/ApiTestHarness';
import {createApiTestHarness} from '@app/api/test/ApiTestHarness';
import {createBuilder} from '@app/api/test/TestRequestBuilder';
import {getTupperService} from '@app/api/tupper/TupperService';
import type {MessageResponse} from '@fluxer/schema/src/domains/message/MessageResponseSchemas';
import {afterAll, beforeAll, beforeEach, describe, expect, it} from 'vitest';

describe('tuppers in personal notes', () => {
	let harness: ApiTestHarness;
	let alice: TestAccount;

	beforeAll(async () => {
		harness = await createApiTestHarness();
	});

	beforeEach(async () => {
		await harness.reset();
		alice = await createTestAccount(harness);
		await createBuilder(harness, alice.token)
			.post('/users/@me/tuppers')
			.body({name: 'Kato', proxy_tags: [{prefix: 'K:', suffix: null}]})
			.execute();
	});

	afterAll(async () => {
		await harness.shutdown();
	});

	it('sends a note with proxy tags as the tupper, and keeps it that way', async () => {
		const sent = await sendChannelMessage(harness, alice.token, alice.userId, 'K: hello');
		expect(sent.content).toBe('hello');

		const [read] = await createBuilder<Array<MessageResponse>>(harness, alice.token)
			.get(`/channels/${alice.userId}/messages`)
			.execute();
		// The test setup's message responses skip this step, which the real ones go through.
		const [shown] = await getTupperService().enrichResponses([read!]);
		expect(shown).toMatchObject({
			id: sent.id,
			content: 'hello',
			proxy: {name: 'Kato', author: {id: alice.userId}},
		});
	});

	it('leaves a note without proxy tags alone', async () => {
		const sent = await sendChannelMessage(harness, alice.token, alice.userId, 'hello');
		expect(sent.content).toBe('hello');
		const [shown] = await getTupperService().enrichResponses([sent]);
		expect(shown!.proxy).toBeUndefined();
	});
});
