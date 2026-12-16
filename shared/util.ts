export function parseLink(value: unknown): string | null {
	if (typeof value !== 'string') return null;
	const link = value.trim();
	if (link.startsWith('#')) return link;
	return URL.canParse(link) ? link : null;
}

/** RGB channels are bytes. Normalize alpha to opacity, including hex 01 (1/255). */
export function parseColor(
	color: unknown,
): [number, number, number, number?] | undefined {
	if (typeof color === 'string') {
		let hex = color.trim();
		if (/^#[\da-f]{3,4}$/i.test(hex)) hex = hex.replace(/[\da-f]/gi, '$&$&');
		if (!/^#(?:[\da-f]{6}|[\da-f]{8})$/i.test(hex)) return;
		const rgb: [number, number, number, number?] = [
			parseInt(hex.slice(1, 3), 16),
			parseInt(hex.slice(3, 5), 16),
			parseInt(hex.slice(5, 7), 16),
		];
		if (hex.length === 9) rgb[3] = parseInt(hex.slice(7), 16) / 255;
		return rgb;
	}
	if (!Array.isArray(color) || (color.length !== 3 && color.length !== 4))
		return;
	for (const channel of color)
		if (!Number.isFinite(channel) || channel < 0 || channel > 255) return;
	const [r, g, b, a] = color;
	return a === undefined ? [r, g, b] : [r, g, b, a <= 1 ? a : a / 255];
}

export function convertColor(color: unknown) {
	const channels = parseColor(color);
	if (!channels)
		throw new TypeError(
			'Invalid color. Use #RGB, #RGBA, #RRGGBB, #RRGGBBAA or an RGB(A) tuple with channels from 0 to 255.',
		);
	return channels;
}
