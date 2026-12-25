// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Sparkcord: mentions of tuppers. A tupper is mentioned like a user, <@its id>, and the ping
// goes to the account it belongs to. Tuppers are stored by account, so this keeps a record per
// tupper id saying whose it is and what to show in the mention. Records come from its owner's
// changes and from the messages it sent, and stay when it's deleted, so old mentions keep
// their name.

import type {UserID} from '@app/api/BrandedTypes';
import {Logger} from '@app/api/Logger';
import {getKVClient} from '@app/api/middleware/ServiceRegistry';
import type {TupperMessageRow, TupperRow} from '@app/api/tupper/TupperTables';

const RECORD_KEY = (tupperId: string) => `sparkcord:tupper:entry:${tupperId}`;
const USER_MENTION = /<@!?(\d{1,20})>/g;
const MAX_LOOKUPS = 200;
const MAX_REMEMBERED = 20_000;

export interface TupperEntry {
	userId: string;
	name: string;
	avatarUrl: string | null;
	color: number | null;
	font: string | null;
}

/** What this process last wrote per tupper, to write only what changed. */
const written = new Map<string, string>();

function markWritten(tupperId: string, value: string): void {
	if (written.size >= MAX_REMEMBERED) written.clear();
	written.set(tupperId, value);
}

/** Records tuppers as they are now; `changed` when they were just written. */
export async function recordTuppers(rows: ReadonlyArray<TupperRow>, changed = false): Promise<void> {
	try {
		const kv = getKVClient();
		for (const row of rows) {
			const id = row.tupper_id.toString();
			const value = serialize(row.user_id, {...row, name: row.display_name || row.name});
			if (!changed && written.get(id) === value) continue;
			await kv.set(RECORD_KEY(id), value);
			markWritten(id, value);
		}
	} catch (error) {
		Logger.warn({error}, '[tuppers] failed to record tuppers for mentions');
	}
}

/** Records tuppers from messages they sent, unless they already have a (newer) record. */
export async function recordTuppersFromMessages(rows: Iterable<TupperMessageRow>): Promise<void> {
	try {
		const kv = getKVClient();
		for (const row of rows) {
			const id = row.tupper_id.toString();
			if (written.has(id)) continue;
			const value = serialize(row.user_id, row);
			await kv.setnx(RECORD_KEY(id), value);
			markWritten(id, value);
		}
	} catch (error) {
		Logger.warn({error}, '[tuppers] failed to record tuppers for mentions');
	}
}

function serialize(
	userId: UserID,
	row: {name: string; avatar_url: string | null; color: number | null; font?: string | null},
): string {
	const entry: TupperEntry = {
		userId: userId.toString(),
		name: row.name,
		avatarUrl: row.avatar_url,
		color: row.color,
		font: row.font ?? null,
	};
	return JSON.stringify(entry);
}

export async function lookUpTuppers(ids: Iterable<string>): Promise<Map<string, TupperEntry>> {
	const found = new Map<string, TupperEntry>();
	const wanted = [...new Set(ids)].slice(0, MAX_LOOKUPS);
	if (wanted.length === 0) return found;
	const values = await getKVClient().mget(...wanted.map(RECORD_KEY));
	wanted.forEach((id, index) => {
		const raw = values[index];
		if (!raw) return;
		try {
			const entry = JSON.parse(raw) as TupperEntry;
			if (/^\d{1,20}$/.test(entry.userId)) found.set(id, entry);
		} catch {}
	});
	return found;
}

/** The ids mentioned as users in a text. */
export function mentionedIds(content: string | null | undefined): Array<string> {
	return content ? Array.from(content.matchAll(USER_MENTION), (match) => match[1]!) : [];
}

/** Puts the owners in place of tuppers among mentioned users. A failure leaves them as they are. */
export async function withTupperOwners<T extends {users: Array<string>}>(mentions: Array<T>): Promise<Array<T>> {
	const ids = mentions.flatMap((entry) => entry.users);
	if (ids.length === 0) return mentions;
	try {
		const tuppers = await lookUpTuppers(ids);
		if (tuppers.size === 0) return mentions;
		return mentions.map((entry) => ({
			...entry,
			users: [...new Set(entry.users.map((id) => tuppers.get(id)?.userId ?? id))],
		}));
	} catch (error) {
		Logger.warn({error}, '[tuppers] failed to find the owners of mentioned tuppers');
		return mentions;
	}
}
