// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Sparkcord: fonts people can pick for how their name is shown. All are SIL Open Font
// License fonts from Google Fonts, bundled with the web app (no requests to Google).

export interface NameFont {
	/** Stable id stored on accounts, community profiles and tuppers. */
	id: string;
	/** Font family name on Google Fonts (also used by the download script). */
	family: string;
	/** Short category, used to group the picker. */
	kind: 'display' | 'script' | 'serif' | 'retro' | 'mono' | 'rounded';
	/** How far (in em) letters lean out past the end of the text; room is kept for it. */
	overhang?: number;
}

export const NAME_FONTS: ReadonlyArray<NameFont> = [
	{id: 'bangers', family: 'Bangers', kind: 'display', overhang: 0.14},
	{id: 'cherry-bomb', family: 'Cherry Bomb One', kind: 'rounded'},
	{id: 'chicle', family: 'Chicle', kind: 'display', overhang: 0.14},
	{id: 'creepster', family: 'Creepster', kind: 'display', overhang: 0.04},
	{id: 'lobster', family: 'Lobster', kind: 'script', overhang: 0.25},
	{id: 'monoton', family: 'Monoton', kind: 'display'},
	{id: 'ribeye', family: 'Ribeye', kind: 'display', overhang: 0.11},
	{id: 'permanent-marker', family: 'Permanent Marker', kind: 'script', overhang: 0.18},
	{id: 'caveat', family: 'Caveat', kind: 'script', overhang: 0.22},
	{id: 'pacifico', family: 'Pacifico', kind: 'script', overhang: 0.22},
	{id: 'sacramento', family: 'Sacramento', kind: 'script', overhang: 0.24},
	{id: 'biorhyme', family: 'BioRhyme', kind: 'serif', overhang: 0.08},
	{id: 'cinzel', family: 'Cinzel', kind: 'serif', overhang: 0.1},
	{id: 'zilla-slab', family: 'Zilla Slab', kind: 'serif', overhang: 0.08},
	{id: 'special-elite', family: 'Special Elite', kind: 'serif', overhang: 0.09},
	{id: 'museomoderno', family: 'MuseoModerno', kind: 'rounded'},
	{id: 'fredoka', family: 'Fredoka', kind: 'rounded'},
	{id: 'comic-neue', family: 'Comic Neue', kind: 'rounded'},
	{id: 'comfortaa', family: 'Comfortaa', kind: 'rounded'},
	{id: 'orbitron', family: 'Orbitron', kind: 'retro'},
	{id: 'pixelify', family: 'Pixelify Sans', kind: 'retro'},
	{id: 'press-start', family: 'Press Start 2P', kind: 'retro'},
	{id: 'space-mono', family: 'Space Mono', kind: 'mono'},
	{id: 'cascadia-code', family: 'Cascadia Code', kind: 'mono'},
];

export const NAME_FONT_IDS: ReadonlySet<string> = new Set(NAME_FONTS.map((font) => font.id));

/**
 * Per-community value meaning "use the normal app font here", overriding the account
 * font. (No per-community value at all means "use my account font".)
 */
export const NAME_FONT_NONE = 'none';

export function isNameFontId(value: unknown): value is string {
	return typeof value === 'string' && NAME_FONT_IDS.has(value);
}
