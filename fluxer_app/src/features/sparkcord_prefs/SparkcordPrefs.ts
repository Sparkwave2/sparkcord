// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Sparkcord: small per-device preferences (kept in this browser or desktop app, not
// synced to the account). A leaf module, so any component can read it.

// The app removes window.localStorage at startup; this is the handle it kept.
import {getProtectedLocalStorage} from '@app/features/platform/state/ProtectedWebStorage';
import {makeAutoObservable} from 'mobx';

const STORAGE_KEY = 'sparkcord.prefs';

interface Prefs {
	/** Show everyone's names in the default font, ignoring name fonts (accessibility). */
	plainNameFonts: boolean;
	/** How strongly the main panels blur the theme background behind them, in pixels. */
	themeBlurPx: number;
	/** How much more solid the preset theme panels are, 0..100 (readability over showing the art). */
	themeTintPercent: number;
	/** Corner rounding as a percentage of the theme's own corners (0 = square, 100 = unchanged). */
	cornerRoundingPercent: number;
	/** Show pronouns after names in messages. */
	showPronouns: boolean;
	/** Show the country flag people chose on their profile after their names. */
	showCountryFlags: boolean;
	/** Show usernames everywhere instead of display names and nicknames. */
	showUsernames: boolean;
	/** Show which kind of app (web, desktop, mobile) other people are on. */
	showPlatformIcons: boolean;
	/** Don't tell others which kind of app this device is. */
	hidePlatform: boolean;
	/** Show a warning mark after messages that were sent on a slow connection. */
	showLatencyWarnings: boolean;
	/** Don't tell others when this device sends messages on a slow connection. */
	hideMyLatency: boolean;
	/** Show every styled role (gradient, rainbow, glow...) as one still colour. */
	simpleRoleColors: boolean;
	/** Don't show the cosmetics people wear over their avatars. */
	hideAvatarCosmetics: boolean;
	/** The desktop app version whose "update available" notice was dismissed. */
	dismissedUpdateVersion: string;
	/** Sparkcord Slug Mode: comma-separated ids of this device's Slug accounts (not secret). */
	slugUserIds: string;
}

const DEFAULTS: Prefs = {
	plainNameFonts: false,
	themeBlurPx: 3,
	themeTintPercent: 35,
	cornerRoundingPercent: 100,
	showPronouns: false,
	showCountryFlags: false,
	showUsernames: false,
	showPlatformIcons: true,
	hidePlatform: false,
	showLatencyWarnings: false,
	hideMyLatency: false,
	simpleRoleColors: false,
	hideAvatarCosmetics: false,
	dismissedUpdateVersion: '',
	slugUserIds: '',
};

function readStored(): Prefs {
	try {
		const raw = getProtectedLocalStorage()?.getItem(STORAGE_KEY) ?? null;
		const parsed = raw ? (JSON.parse(raw) as Partial<Prefs>) : {};
		const prefs = {...DEFAULTS};
		for (const key of Object.keys(DEFAULTS) as Array<keyof Prefs>) {
			if (typeof parsed[key] === typeof DEFAULTS[key]) prefs[key] = parsed[key] as never;
		}
		return prefs;
	} catch {
		return {...DEFAULTS};
	}
}

class SparkcordPrefs {
	values: Prefs = readStored();

	constructor() {
		makeAutoObservable(this, {}, {autoBind: true});
		try {
			// Keep other windows of the app in step.
			window.addEventListener('storage', (event) => {
				if (event.key === STORAGE_KEY) this.reload();
			});
		} catch {}
	}

	private reload(): void {
		this.values = readStored();
	}

	get<K extends keyof Prefs>(key: K): Prefs[K] {
		return this.values[key];
	}

	set<K extends keyof Prefs>(key: K, value: Prefs[K]): void {
		this.values = {...this.values, [key]: value};
		try {
			getProtectedLocalStorage()?.setItem(STORAGE_KEY, JSON.stringify(this.values));
		} catch {}
	}
}

export default new SparkcordPrefs();
