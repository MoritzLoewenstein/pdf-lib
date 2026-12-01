import type { ColorInput, RGBAColor, RGBColor } from './types.ts';

export function parseLink(value: unknown): string | null {
	if (typeof value !== 'string') return null;
	const link = value.trim();
	return URL.canParse(link) ? link : null;
}

/**
 * @description Normalizes hex or rgb values to an array of [r, g, b, a] or [r, g, b].
 * @param {String|Array} color Hex string or array of [r, g, b] or [r, g, b, a].
 * @returns {Array} [r, g, b, a] or [r, g, b]
 */
export function convertColor(color: ColorInput): RGBColor | RGBAColor {
	if (typeof color === 'string') {
		if (color.startsWith('#')) {
			const hex = color.substring(1);
			const r = parseInt(hex.substring(0, 2), 16);
			const g = parseInt(hex.substring(2, 4), 16);
			const b = parseInt(hex.substring(4, 6), 16);
			if (hex.length > 6) {
				const a = parseInt(hex.substring(6, 8), 16);
				return [r, g, b, a];
			}
			return [r, g, b];
		}
	}
	return color as RGBColor | RGBAColor;
}
