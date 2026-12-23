import { points } from './length.ts';

/** Inline XML and URL/file sources share the renderers' resource caches. */
export function svgSource(source: string): string {
	return source.trimStart().startsWith('<')
		? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(source)}`
		: source;
}

async function svgRoot(source: string) {
	const document =
		typeof DOMParser !== 'undefined'
			? new DOMParser().parseFromString(source, 'image/svg+xml')
			: new (await import('@xmldom/xmldom')).DOMParser({
					onError: (level, message) => {
						if (level !== 'warning') throw new Error(`Invalid SVG: ${message}`);
					},
				}).parseFromString(source, 'image/svg+xml');
	if (document.getElementsByTagName('parsererror').length)
		throw new Error('Invalid SVG document.');
	const root = document.documentElement;
	if (root?.localName !== 'svg')
		throw new Error('Expected an SVG root element.');
	return root;
}

/** Stretch in SVG coordinates so link annotations scale with the artwork. */
export async function stretchSvg(source: string) {
	const root = await svgRoot(source);
	root.setAttribute('preserveAspectRatio', 'none');
	return 'outerHTML' in root ? root.outerHTML : root.toString();
}

/** Intrinsic dimensions in CSS pixels; auto sizing uses one point per intrinsic pixel. */
export async function svgDimensions(source: string): Promise<{
	width: number;
	height: number;
}> {
	const root = await svgRoot(source);
	const length = (attribute: string) => {
		const value = root.getAttribute(attribute)?.trim();
		if (!value) return;
		const pixels = Number(value);
		if (Number.isFinite(pixels)) return pixels;
		const size = points(value) / points('1px');
		return Number.isFinite(size) ? size : undefined;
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
	if (viewBox && ratio) {
		width ??= height === undefined ? viewBox[2] : height * ratio;
		height ??= width / ratio;
	}
	if (
		width === undefined ||
		height === undefined ||
		width <= 0 ||
		height <= 0 ||
		!Number.isFinite(width) ||
		!Number.isFinite(height)
	) {
		throw new Error(
			'SVG auto sizing requires positive width/height or a viewBox. Use explicit node dimensions for percentage-only SVGs.',
		);
	}
	return { width, height };
}
