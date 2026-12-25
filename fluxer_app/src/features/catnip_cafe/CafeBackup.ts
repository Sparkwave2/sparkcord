// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Sparkcord Catnip Café: a copy of the café on this device, written every few seconds. It
// covers what the server never got: a crash, a closed window, or no connection.

import type {LocalProgress} from '@app/features/catnip_cafe/CafeSync';
import {getProtectedLocalStorage} from '@app/features/platform/state/ProtectedWebStorage';

const KEY = (userId: string, slot: number) => `sparkcord:catnip-cafe:backup:${userId}:${slot}`;

export interface CafeBackup extends LocalProgress {
	save: string;
}

export function readBackup(userId: string, slot: number): CafeBackup | null {
	try {
		const raw = getProtectedLocalStorage()?.getItem(KEY(userId, slot));
		if (!raw) return null;
		const value = JSON.parse(raw) as Partial<CafeBackup>;
		const isVersion = (entry: unknown) => entry === null || typeof entry === 'number';
		if (typeof value.save !== 'string' || typeof value.copy !== 'string') return null;
		if (typeof value.savedAt !== 'number' || typeof value.lifetimeAll !== 'number') return null;
		if (typeof value.unsavedActions !== 'number' || typeof value.syncedLifetime !== 'number') return null;
		if (!isVersion(value.version) || !isVersion(value.resetAt)) return null;
		return value as CafeBackup;
	} catch {
		return null;
	}
}

export function writeBackup(userId: string, slot: number, backup: CafeBackup): void {
	try {
		getProtectedLocalStorage()?.setItem(KEY(userId, slot), JSON.stringify(backup));
	} catch (error) {
		console.warn('[cafe] keeping a copy on this device failed', error);
	}
}

export function clearBackup(userId: string, slot: number): void {
	try {
		getProtectedLocalStorage()?.removeItem(KEY(userId, slot));
	} catch {}
}
