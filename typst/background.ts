import { normalizeBackground } from '../shared/background.ts';
import type { Percentage } from '../shared/length.ts';
import type { BackgroundSettings } from '../shared/types.ts';
import type { TypstDocument } from './document.ts';
import type { Node } from './nodes.ts';

function length(value: number | Percentage, basis: string) {
	return typeof value === 'number'
		? `${value}pt`
		: `(${basis}) * ${Number(value.slice(0, -1)) / 100}`;
}

// A fixed repeating tile can be a native cell fill. Other placements need
// the final cell dimensions, and transparent images may need a color below.
export async function cellImage(
	renderer: TypstDocument,
	settings: BackgroundSettings,
) {
	const source = settings.backgroundImage;
	if (!source) return {};
	const { size, x, y, repeatX, repeatY } = normalizeBackground(settings);
	if (
		repeatX &&
		repeatY &&
		settings.backgroundColor == null &&
		typeof size !== 'string' &&
		typeof size[0] === 'number' &&
		typeof size[1] === 'number' &&
		size[0] > 0 &&
		size[1] > 0 &&
		(x === '0%' || x === 0) &&
		(y === '0%' || y === 0)
	) {
		const w = `${size[0]}pt`,
			h = `${size[1]}pt`;
		const image = await renderer.image(source, w, h, 'stretch', '');
		return { fill: `tiling(size: (${w}, ${h}), relative: "self", [${image}])` };
	}
	if (!repeatX && !repeatY && x === '50%' && y === '50%' && size === 'cover')
		return { layer: await renderer.image(source, '100%', '100%', size, '') };
	return { layer: await backgroundLayer(renderer, settings) };
}

// The worker resolves percentages against the actual fragment, including
// stretched grid cells and pages with different orientations.
export async function backgroundLayer(
	renderer: TypstDocument,
	settings: BackgroundSettings,
	node?: Node,
	round = '',
) {
	const source = settings.backgroundImage;
	if (!source) return '';
	const { size, x, y, repeatX, repeatY } = normalizeBackground(settings);
	const borders = node?.borders;
	const left = borders?.left?.width ?? 0;
	const top = borders?.top?.width ?? 0;
	const horizontal = left + (borders?.right?.width ?? 0);
	const vertical = top + (borders?.bottom?.width ?? 0);
	let width: string;
	let height: string;
	if (typeof size !== 'string' && size[0] !== 'auto' && size[1] !== 'auto') {
		width = length(size[0], 'w');
		height = length(size[1], 'h');
	} else {
		const { width: naturalWidth, ratio } =
			await renderer.backgroundDimensions(source);
		if (typeof size === 'string') {
			width = `calc.${size === 'cover' ? 'max' : 'min'}(w, h * ${ratio})`;
			height = `iw / ${ratio}`;
		} else if (size[1] !== 'auto') {
			height = length(size[1], 'h');
			width = `(${height}) * ${ratio}`;
		} else {
			width = size[0] === 'auto' ? naturalWidth : length(size[0], 'w');
			height = `iw / ${ratio}`;
		}
	}
	const image = await renderer.image(source, 'iw', 'ih', 'stretch', '');
	// A gap larger than the painted extent prevents a second tile on a
	// non-repeating axis, even for a negative or off-box origin.
	const paint =
		repeatX || repeatY
			? `let tile = tiling(size: (iw, ih), relative: "self", offset: (dx, dy),
			spacing: (${repeatX ? '0pt' : 'region.width + calc.abs(dx)'}, ${repeatY ? '0pt' : 'region.height + calc.abs(dy)'}), [${image}])
			rect(width: 100%, height: 100%, stroke: none, fill: tile${round})`
			: `block(width: 100%, height: 100%, clip: true${round})[#place(top + left, dx: dx, dy: dy)[${image}]]`;
	// Auto rows probe with infinite height before laying out the final cell.
	const layer = `#layout(region => {
		let w = region.width - ${horizontal}pt
		let h = region.height - ${vertical}pt
		if w <= 0pt or h <= 0pt or h / 1pt == calc.inf or w / 1pt == calc.inf { return [] }
		let iw = ${width}
		let ih = ${height}
		if iw <= 0pt or ih <= 0pt { return [] }
		let dx = ${left}pt + ${length(x, 'w - iw')}
		let dy = ${top}pt + ${length(y, 'h - ih')}
		${paint}
	})`;
	return node?.paintTemplates?.repeat(layer) ?? layer;
}
