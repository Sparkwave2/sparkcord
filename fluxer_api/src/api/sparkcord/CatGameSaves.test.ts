// SPDX-License-Identifier: AGPL-3.0-or-later

import type {TestAccount} from '@app/api/auth/tests/AuthTestUtils';
import {createTestAccount} from '@app/api/auth/tests/AuthTestUtils';
import type {ApiTestHarness} from '@app/api/test/ApiTestHarness';
import {createApiTestHarness} from '@app/api/test/ApiTestHarness';
import {createBuilder} from '@app/api/test/TestRequestBuilder';
import {afterAll, beforeAll, beforeEach, describe, expect, it} from 'vitest';

interface Save {
	save: string | null;
	updated_at: number | null;
	slot: number;
	reset_at: number | null;
}

interface Earlier {
	saves: Array<{saved_at: number; purrs: number; lives: number}>;
}

describe('Catnip Café saves', () => {
	let harness: ApiTestHarness;
	let alice: TestAccount;

	beforeAll(async () => {
		harness = await createApiTestHarness();
	});

	beforeEach(async () => {
		await harness.reset();
		alice = await createTestAccount(harness);
	});

	afterAll(async () => {
		await harness.shutdown();
	});

	const body = (purrs: number, base: number | null) => ({
		save: JSON.stringify({lifetimeAll: purrs, livesEarned: 0}),
		lifetime_purrs: purrs,
		lives: 0,
		slot: 1,
		base_updated_at: base,
	});
	const put = (purrs: number, base: number | null, extra: object = {}) =>
		createBuilder<Save>(harness, alice.token)
			.put('/sparkcord/catgame/save')
			.body({...body(purrs, base), ...extra})
			.execute();
	const get = () => createBuilder<Save>(harness, alice.token).get('/sparkcord/catgame/save').execute();
	const earlier = () => createBuilder<Earlier>(harness, alice.token).get('/sparkcord/catgame/earlier').execute();

	it('keeps a save that is replaced by one with less progress', async () => {
		const first = await put(10, null);
		const second = await put(5000, first.updated_at);
		const third = await put(6000, second.updated_at);
		// The first replacement is kept as the hourly one; the next is too soon.
		expect((await earlier()).saves.map((save) => save.purrs)).toEqual([10]);
		await put(3, third.updated_at);
		expect((await earlier()).saves.map((save) => save.purrs)).toEqual([6000, 10]);
	});

	it('keeps progress from elsewhere that gets overruled', async () => {
		const first = await put(10, null);
		const second = await put(100, first.updated_at);
		await put(101, second.updated_at, {keep_previous: true});
		expect((await earlier()).saves.map((save) => save.purrs)).toEqual([100, 10]);
	});

	it('brings back an emptied slot, and says it was reset', async () => {
		await put(7000, null);
		expect((await get()).reset_at).toBeNull();
		await createBuilder(harness, alice.token).delete('/sparkcord/catgame/save').expect(204).execute();
		const empty = await get();
		expect(empty.save).toBeNull();
		expect(empty.reset_at).toBeGreaterThan(0);
		const [kept] = (await earlier()).saves;
		await createBuilder(harness, alice.token)
			.post('/sparkcord/catgame/earlier/restore')
			.body({slot: 1, saved_at: kept!.saved_at})
			.execute();
		const restored = await get();
		expect(JSON.parse(restored.save!)).toMatchObject({lifetimeAll: 7000});
		expect(restored.reset_at).not.toBe(empty.reset_at);
	});

	it('never throws out the save with the most purrs', async () => {
		let version = (await put(9000, null)).updated_at;
		for (let purrs = 20; purrs > 5; purrs--) version = (await put(purrs, version)).updated_at;
		const {saves} = await earlier();
		expect(saves.length).toBeLessThan(10);
		expect(Math.max(...saves.map((save) => save.purrs))).toBe(9000);
	});
});
