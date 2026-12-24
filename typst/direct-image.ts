import { normalizeBackground } from '../shared/background.ts';
import { borderRadii } from '../shared/borders.ts';
import { imagePlacement, positionFractions } from '../shared/image-size.ts';
import type { Percentage } from '../shared/length.ts';
import type { BackgroundSettings } from '../shared/types.ts';
import type { TypstDocument } from './document.ts';
import { type Image, type Node, Svg } from './nodes.ts';

export async function exportImage(node: Image, renderer: TypstDocument) {
	const {
		alt,
		objectFit,
		objectPosition,
		info,
		maxHeight,
		minHeight,
		flexGrow,
		flexBasis,
	} = node.settings;
	renderer.validateAlt(alt);
	const { px, py } = positionFractions(objectPosition);
	return {
		path: await renderer.imagePath(node.source),
		alt,
		contain: node instanceof Svg && !objectFit,
		info:
			info && !(node instanceof Svg) ? [info.width, info.height] : undefined,
		fit: objectFit ?? 'fill',
		position: [px, py],
		maxHeight,
		minHeight,
		flex: !!flexGrow || flexBasis !== undefined,
	};
}

export async function directImage(
	node: Image,
	renderer: TypstDocument,
	allocated = node.height,
) {
	renderer.validateAlt(node.settings.alt);
	const width = node.innerWidth;
	const height = allocated - node.totalInsetY;
	const art = await imagePlacement(node.settings, width, height, () =>
		node.dimensions(),
	);
	return {
		path: await renderer.imagePath(node.source),
		alt: node.settings.alt,
		contain: node instanceof Svg && !node.settings.objectFit,
		viewport: [width, height],
		art,
	};
}

// Send the absolute and relative parts separately: the fragment's dimensions
// (and the space left after sizing the image) are only known during layout.
function length(value: number | Percentage | 'auto') {
	if (value === 'auto') return null;
	return typeof value === 'number' ? [value, 0] : [0, parseFloat(value) / 100];
}

export async function directBackground(
	settings: BackgroundSettings,
	renderer: TypstDocument,
	node?: Node,
) {
	if (!settings.backgroundImage) return;
	const { size, x, y, repeatX, repeatY } = normalizeBackground(settings);
	const borders = node?.borders;
	return {
		path: await renderer.imagePath(settings.backgroundImage),
		size: typeof size === 'string' ? size : size.map(length),
		position: [length(x), length(y)],
		repeat: [repeatX, repeatY],
		borders: [
			borders?.left?.width ?? 0,
			borders?.top?.width ?? 0,
			borders?.right?.width ?? 0,
			borders?.bottom?.width ?? 0,
		],
		radii: node && borderRadii(node.settings),
	};
}
