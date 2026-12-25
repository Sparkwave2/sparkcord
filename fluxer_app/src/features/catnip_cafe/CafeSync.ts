// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Sparkcord Catnip Café: decides which progress to keep when this device's café and the save
// on the server differ. Free of imports, so it can be tested on its own.

export interface LocalProgress {
	/** Which running copy of the game wrote this, and when. */
	copy: string;
	savedAt: number;
	lifetimeAll: number;
	/** The server's version (updated_at) this progress builds on; null when there was none. */
	version: number | null;
	/** When the slot was last emptied or put back to an earlier save, as far as this copy knows. */
	resetAt: number | null;
	/** Things the player did here that the server hasn't confirmed saving. */
	unsavedActions: number;
	/** Purrs earned in total, as of the last save the server confirmed (or the last load). */
	syncedLifetime: number;
}

export interface ServerProgress {
	/** What the save says; null when the slot is empty or its save can't be read. */
	save: {copy: string; savedAt: number; lifetimeAll: number} | null;
	version: number | null;
	resetAt: number | null;
}

/**
 * 'local' keeps this device's progress (and saves it over the server's), 'server' switches to
 * the server's. Progress is only given up for a save that is really newer, never for an empty,
 * unreadable or older one.
 */
export function chooseProgress(local: LocalProgress, server: ServerProgress): 'local' | 'server' {
	// Emptied or restored on purpose since: that's what the player asked for.
	if (server.resetAt !== local.resetAt) return 'server';
	// Nobody else saved since, so ours is the continuation.
	if (server.version === local.version) return 'local';
	if (!server.save) return 'local';
	// Our own save that arrived without us hearing back.
	if (server.save.copy !== '' && server.save.copy === local.copy) {
		return local.savedAt >= server.save.savedAt ? 'local' : 'server';
	}
	// Totals only ever grow, so a smaller one than we already saved is an older save.
	if (server.save.lifetimeAll < local.syncedLifetime) return 'local';
	// Another tab or device played on, and nothing was done here meanwhile.
	if (local.unsavedActions === 0) return 'server';
	return local.lifetimeAll > server.save.lifetimeAll ? 'local' : 'server';
}
