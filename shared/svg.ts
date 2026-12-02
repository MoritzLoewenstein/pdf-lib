import { DOMParser } from '@xmldom/xmldom';

/** Inline XML and URL/file sources share the renderers' resource caches. */
export function svgSource(source: string): string {
	return source.trimStart().startsWith('<')
		? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(source)}`
		: source;
}

/** Intrinsic CSS-pixel dimensions, used as design units just like raster images. */
export function svgDimensions(source: string): {
	width: number;
	height: number;
} {
	const document = new DOMParser({
		onError: (level, message) => {
			if (level !== 'warning') throw new Error(`Invalid SVG: ${message}`);
		},
	}).parseFromString(source, 'image/svg+xml');
	const root = document.documentElement;
	if (root?.localName !== 'svg')
		throw new Error('Expected an SVG root element.');
	const length = (attribute: string) => {
		const match = root
			.getAttribute(attribute)
			?.trim()
			.match(
				/^([+]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)\s*(px|pt|pc|in|cm|mm|q)?$/i,
			);
		const units = {
			px: 1,
			pt: 96 / 72,
			pc: 16,
			in: 96,
			cm: 96 / 2.54,
			mm: 96 / 25.4,
			q: 96 / 101.6,
		};
		return match
			? Number(match[1]) *
					units[(match[2]?.toLowerCase() ?? 'px') as keyof typeof units]
			: undefined;
	};
	const viewBox = root
		.getAttribute('viewBox')
		?.trim()
		.split(/[\s,]+/)
		.map(Number);
	const ratio =
		viewBox?.length === 4 &&
		viewBox.every(Number.isFinite) &&
		viewBox[2] > 0 &&
		viewBox[3] > 0
			? viewBox[2] / viewBox[3]
			: undefined;
	let width = length('width');
	let height = length('height');
	if (ratio) {
		width ??= height === undefined ? viewBox[2] : height * ratio;
		height ??= width / ratio;
	}
	if (
		!(
			width > 0 &&
			height > 0 &&
			Number.isFinite(width) &&
			Number.isFinite(height)
		)
	) {
		throw new Error(
			'SVG auto sizing requires positive width/height or a viewBox. Use explicit node dimensions for percentage-only SVGs.',
		);
	}
	return { width, height };
}
