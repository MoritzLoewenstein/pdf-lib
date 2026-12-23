import {
	isPercentage,
	type Percentage,
	points,
	relativePoints,
} from './length.ts';
import type { BackgroundSettings } from './types.ts';

type Offset = number | Percentage;
type Component = Offset | 'auto';
export interface NormalizedBackground {
	size: 'cover' | 'contain' | [Component, Component];
	x: Offset;
	y: Offset;
	repeatX: boolean;
	repeatY: boolean;
}

function pair(value: unknown, name: string): readonly unknown[] {
	if (Array.isArray(value)) {
		if (value.length === 2 && value[1] !== undefined) return value;
	} else {
		const parts =
			typeof value === 'string' ? value.trim().split(/\s+/) : [value];
		if (parts.length <= 2) return parts;
	}
	throw new RangeError(`${name} requires one or two values.`);
}

function position(value: unknown, axis: 'X' | 'Y'): Offset {
	if (value === (axis === 'X' ? 'left' : 'top')) return '0%';
	if (value === (axis === 'X' ? 'right' : 'bottom')) return '100%';
	if (value === 'center') return '50%';
	if (isPercentage(value, true)) return value;
	const n =
		typeof value === 'number' || typeof value === 'string'
			? points(value)
			: NaN;
	if (!Number.isFinite(n))
		throw new RangeError(`Invalid backgroundPosition${axis}.`);
	return n;
}

function component(value: unknown): Component {
	if (value === 'auto' || isPercentage(value)) return value;
	const n =
		typeof value === 'number' || typeof value === 'string'
			? points(value)
			: NaN;
	if (!Number.isFinite(n) || n < 0)
		throw new RangeError('Invalid backgroundSize.');
	return n;
}

export function validateBackgroundImage(source: string | null | undefined) {
	if (source != null && !source.trim())
		throw new TypeError('backgroundImage requires a non-empty image source.');
}

export function normalizeBackground(
	settings: BackgroundSettings,
): NormalizedBackground {
	const {
		backgroundSize,
		backgroundPosition,
		backgroundPositionX,
		backgroundPositionY,
		backgroundRepeat,
	} = settings;
	let size: NormalizedBackground['size'];
	if (backgroundSize === 'cover' || backgroundSize === 'contain')
		size = backgroundSize;
	else {
		const [w, h = 'auto'] = pair(
			backgroundSize === undefined ? 'auto' : backgroundSize,
			'backgroundSize',
		);
		size = [component(w), component(h)];
	}
	let [a, b = 'center'] = pair(
		backgroundPosition === undefined ? '0% 0%' : backgroundPosition,
		'backgroundPosition',
	);
	// Only keyword pairs can be written in vertical-first order.
	if (
		(a === 'top' || a === 'bottom' || a === 'center') &&
		(b === 'left' || b === 'right' || b === 'center')
	)
		[a, b] = [b, a];
	const x = position(a, 'X');
	const y = position(b, 'Y');
	const repeat = backgroundRepeat === undefined ? 'repeat' : backgroundRepeat;
	if (!['repeat', 'no-repeat', 'repeat-x', 'repeat-y'].includes(repeat))
		throw new RangeError('Invalid backgroundRepeat.');
	return {
		size,
		x:
			backgroundPositionX === undefined
				? x
				: position(backgroundPositionX, 'X'),
		y:
			backgroundPositionY === undefined
				? y
				: position(backgroundPositionY, 'Y'),
		repeatX: repeat === 'repeat' || repeat === 'repeat-x',
		repeatY: repeat === 'repeat' || repeat === 'repeat-y',
	};
}

export function backgroundPlacement(
	{ size, x, y }: NormalizedBackground,
	width: number,
	height: number,
	natural: { width: number; height: number },
) {
	if (
		![natural.width, natural.height].every((n) => Number.isFinite(n) && n > 0)
	)
		throw new RangeError(
			'Background image dimensions must be positive and finite.',
		);
	let w: number, h: number;
	if (typeof size === 'string') {
		const sx = width / natural.width;
		const sy = height / natural.height;
		const scale = size === 'cover' ? Math.max(sx, sy) : Math.min(sx, sy);
		w = scale === sx ? width : natural.width * scale;
		h = scale === sy ? height : natural.height * scale;
	} else {
		const [a, b] = size;
		const ratio = natural.width / natural.height;
		if (a === 'auto') {
			h = b === 'auto' ? natural.height : relativePoints(b, height);
			w = b === 'auto' ? natural.width : h * ratio;
		} else {
			w = relativePoints(a, width);
			h = b === 'auto' ? w / ratio : relativePoints(b, height);
		}
	}
	const tile = {
		x: relativePoints(x, width - w),
		y: relativePoints(y, height - h),
		width: w,
		height: h,
	};
	if (!Object.values(tile).every(Number.isFinite))
		throw new RangeError('Background placement must be finite.');
	return tile;
}

/** Start at the tile overlapping the clip edge, independent of how far the anchor is offset. */
function tileAxis(
	offset: number,
	size: number,
	extent: number,
	repeat: boolean,
) {
	if (!repeat)
		return {
			start: offset,
			count: offset < extent && offset + size > 0 ? 1 : 0,
		};
	const remainder = offset % size;
	const start = remainder > 0 ? remainder - size : remainder;
	return { start, count: Math.ceil((extent - start) / size) };
}

export function backgroundGrid(
	{ repeatX, repeatY }: NormalizedBackground,
	tile: ReturnType<typeof backgroundPlacement>,
	width: number,
	height: number,
) {
	if (!tile.width || !tile.height) return;
	const x = tileAxis(tile.x, tile.width, width, repeatX);
	const y = tileAxis(tile.y, tile.height, height, repeatY);
	if (!x.count || !y.count) return;
	return { x: x.start, y: y.start, columns: x.count, rows: y.count };
}
