import { normalizeBackground } from '../shared/background.ts';
import { borderRadii } from '../shared/borders.ts';
import { positionFractions } from '../shared/image-size.ts';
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
	const { width, height } = node.settings;
	const skipArtwork =
		node.measurementOnly &&
		((info && !(node instanceof Svg)) ||
			(typeof height === 'number' && width !== undefined && width !== 'auto'));
	return {
		path: skipArtwork ? '' : await renderer.imagePath(node.source),
		alt,
		contain: node instanceof Svg && !objectFit,
		info:
			info && !(node instanceof Svg) ? [info.width, info.height] : undefined,
		fit: skipArtwork ? 'fill' : (objectFit ?? 'fill'),
		position: [px, py],
		maxHeight,
		minHeight,
		flex: !!flexGrow || flexBasis !== undefined,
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
