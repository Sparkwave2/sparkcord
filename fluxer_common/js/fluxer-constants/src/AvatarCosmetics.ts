// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Sparkcord: avatar cosmetics people can wear. A cosmetic is an image drawn on top of
// the avatar, wherever the avatar appears. The image files are bundled with the web app
// under /assets/cosmetics/. To add one: put its file there and add an entry here.

export interface AvatarCosmetic {
	/** Stable id stored on accounts. */
	id: string;
	name: string;
	/** File name under /assets/cosmetics/. */
	file: string;
	/**
	 * Size relative to the avatar: 1 covers it exactly; larger values let a frame reach
	 * outside the avatar's edge.
	 */
	scale: number;
}

// Drawn on a 140x140 canvas with the avatar as the circle at 70,70, radius 50: scale 1.4.
export const AVATAR_COSMETICS: ReadonlyArray<AvatarCosmetic> = [
	{id: 'cat-ears', name: 'Cat ears', file: 'cat-ears.svg', scale: 1.4},
	{id: 'cat-ears-black', name: 'Black cat ears', file: 'cat-ears-black.svg', scale: 1.4},
	{id: 'fox-ears', name: 'Fox ears', file: 'fox-ears.svg', scale: 1.4},
	{id: 'bunny-ears', name: 'Bunny ears', file: 'bunny-ears.svg', scale: 1.4},
	{id: 'devil-horns', name: 'Devil horns', file: 'devil-horns.svg', scale: 1.4},
	{id: 'halo', name: 'Halo', file: 'halo.svg', scale: 1.4},
	{id: 'crown', name: 'Crown', file: 'crown.svg', scale: 1.4},
	{id: 'flower-crown', name: 'Flower crown', file: 'flower-crown.svg', scale: 1.4},
	{id: 'headphones', name: 'Headphones', file: 'headphones.svg', scale: 1.4},
	{id: 'santa-hat', name: 'Winter hat', file: 'santa-hat.svg', scale: 1.4},
];

const BY_ID = new Map(AVATAR_COSMETICS.map((cosmetic) => [cosmetic.id, cosmetic]));

export function getAvatarCosmetic(id: string | null | undefined): AvatarCosmetic | null {
	return id ? (BY_ID.get(id) ?? null) : null;
}

export function isAvatarCosmeticId(id: string): boolean {
	return BY_ID.has(id);
}
