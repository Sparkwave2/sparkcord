// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Sparkcord Catnip Café: how saves are stored, and the earlier saves kept beside each one so
// lost progress can be brought back: some from the last hours, then one a day for a week, and
// always the save that gets replaced by one with less progress, emptied or restored over. The one
// with the most purrs is never thrown out.

import type {IKVProvider} from '@pkgs/kv_client/src/IKVProvider';

export interface StoredSave {
	save: string;
	updated_at: number;
	purrs?: number;
	lives?: number;
}

// Slot 1 keeps the key the game used before it had slots.
export const SAVE_KEY = (userId: string, slot: number) =>
	slot === 1 ? `sparkcord:catgame:save:${userId}` : `sparkcord:catgame:save:${userId}:${slot}`;
/** A hash of updated_at to save. */
const EARLIER_KEY = (userId: string, slot: number) => `sparkcord:catgame:earlier:${userId}:${slot}`;

/** Set for as long as no ordinary earlier save is due. */
const RECENT_KEY = (userId: string, slot: number) => `sparkcord:catgame:earlier-recent:${userId}:${slot}`;

const DAY_MS = 24 * 60 * 60_000;
/** How far apart the ordinary earlier saves are. */
const KEEP_EVERY_SECONDS = 60 * 60;
/** This many of the newest are kept whatever their age. */
const KEEP_NEWEST = 6;
const KEEP_DAYS = 7;

export function parseStored(raw: string | null): StoredSave | null {
	if (!raw) return null;
	try {
		const value = JSON.parse(raw) as Partial<StoredSave>;
		if (typeof value.save !== 'string' || typeof value.updated_at !== 'number') return null;
		return value as StoredSave;
	} catch {
		return null;
	}
}

/** Purrs and Lives of a stored save (older records only have them inside the save itself). */
export function storedTotals(stored: StoredSave): {purrs: number; lives: number} {
	if (typeof stored.purrs === 'number' && typeof stored.lives === 'number') {
		return {purrs: stored.purrs, lives: stored.lives};
	}
	try {
		const game = JSON.parse(stored.save) as {lifetimeAll?: unknown; livesEarned?: unknown};
		const purrs = typeof game.lifetimeAll === 'number' && Number.isFinite(game.lifetimeAll) ? game.lifetimeAll : 0;
		const lives = typeof game.livesEarned === 'number' && Number.isFinite(game.livesEarned) ? game.livesEarned : 0;
		return {purrs: Math.floor(purrs), lives: Math.floor(lives)};
	} catch {
		return {purrs: 0, lives: 0};
	}
}

/** Earlier saves of a slot, newest first. */
export async function listEarlierSaves(kv: IKVProvider, userId: string, slot: number): Promise<Array<StoredSave>> {
	const entries = Object.values(await kv.hgetall(EARLIER_KEY(userId, slot)));
	return entries
		.map(parseStored)
		.filter((stored): stored is StoredSave => stored !== null)
		.sort((a, b) => b.updated_at - a.updated_at);
}

/** Which of these (newest first) can go. */
function outdated(saves: ReadonlyArray<StoredSave>, now: number): Array<StoredSave> {
	const days = new Set<number>();
	const most = Math.max(...saves.map((stored) => storedTotals(stored).purrs));
	return saves.filter((stored, index) => {
		const day = Math.floor(stored.updated_at / DAY_MS);
		const firstOfDay = !days.has(day);
		days.add(day);
		if (index < KEEP_NEWEST || storedTotals(stored).purrs === most) return false;
		return !firstOfDay || now - stored.updated_at > KEEP_DAYS * DAY_MS;
	});
}

/** Keeps a save that is about to be replaced: always when `must`, otherwise about once an hour. */
export async function keepEarlierSave(
	kv: IKVProvider,
	userId: string,
	slot: number,
	stored: StoredSave,
	must: boolean,
): Promise<void> {
	const due = await kv.setnx(RECENT_KEY(userId, slot), '1', KEEP_EVERY_SECONDS);
	if (!must && !due) return;
	const key = EARLIER_KEY(userId, slot);
	const saves = await listEarlierSaves(kv, userId, slot);
	await kv.hset(key, String(stored.updated_at), JSON.stringify(stored));
	const all = [stored, ...saves.filter((entry) => entry.updated_at !== stored.updated_at)];
	const gone = outdated(all, Date.now()).map((entry) => String(entry.updated_at));
	if (gone.length > 0) await kv.hdel(key, ...gone);
}

export async function takeEarlierSave(
	kv: IKVProvider,
	userId: string,
	slot: number,
	savedAt: number,
): Promise<StoredSave | null> {
	const [raw] = await kv.hmget(EARLIER_KEY(userId, slot), String(savedAt));
	return parseStored(raw ?? null);
}
