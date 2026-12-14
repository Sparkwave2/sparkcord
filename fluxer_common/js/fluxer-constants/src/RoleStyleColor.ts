// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Sparkcord: the single colour that stands in for a role's name style (gradient, rainbow,
// alternating) wherever the style itself can't be drawn. The server sends it as the role's
// colour when the role has none, so vanilla Fluxer clients and bots don't show the name in
// white; the app uses it for "simplified role colours".

interface StyleColors {
	type: string;
	colors?: ReadonlyArray<number>;
	simple_color?: number | null;
}

const channels = (color: number): [number, number, number] => [(color >> 16) & 0xff, (color >> 8) & 0xff, color & 0xff];

/** How far a colour is from grey, 0 to 255. */
function chroma(color: number): number {
	const rgb = channels(color);
	return Math.max(...rgb) - Math.min(...rgb);
}

/** The mix of some colours; when mixing turns them to mud, the most vivid one instead. */
function blendColors(colors: ReadonlyArray<number>): number {
	const sum = [0, 0, 0];
	for (const color of colors) channels(color).forEach((value, i) => (sum[i]! += value));
	const [r, g, b] = sum.map((value) => Math.round(value / colors.length)) as [number, number, number];
	const mix = (r << 16) | (g << 8) | b;
	const average = colors.reduce((total, color) => total + chroma(color), 0) / colors.length;
	if (chroma(mix) >= average * 0.5) return mix;
	return colors.reduce((best, color) => (chroma(color) > chroma(best) ? color : best));
}

/** A bright colour picked by the seed: random-looking, but always the same for one role. */
function seededColor(seed: string): number {
	let hash = 2166136261;
	for (let i = 0; i < seed.length; i++) {
		hash ^= seed.charCodeAt(i);
		hash = Math.imul(hash, 16777619);
	}
	const hue = (hash >>> 0) % 360;
	// HSL(hue, 75%, 62%) as RGB.
	const s = 0.75;
	const l = 0.62;
	const a = s * Math.min(l, 1 - l);
	const channel = (n: number) => {
		const k = (n + hue / 30) % 12;
		return Math.round(255 * (l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1))));
	};
	return (channel(0) << 16) | (channel(8) << 8) | channel(4);
}

/** The stand-in colour for a style, or null when the plain role colour already does the job. */
export function roleStyleStandInColor(style: StyleColors | null | undefined, seed: string): number | null {
	if (!style || style.type === 'solid') return null;
	if (style.simple_color != null) return style.simple_color;
	if (style.type === 'rainbow') return seededColor(seed);
	return style.colors && style.colors.length > 0 ? blendColors(style.colors) : null;
}

/** The role colour to send to clients: the role's own, or the stand-in when it has none. */
export function effectiveRoleColor(color: number, style: StyleColors | null | undefined, seed: string): number {
	return color || (roleStyleStandInColor(style, seed) ?? 0);
}
