import type { ImageSettings } from './types.ts';

type Dimensions = { width: number; height: number };

export async function fitImageSize(
	width: number | 'auto',
	height: number | 'auto',
	maxWidth: number,
	maxHeight: number,
	dimensions: () => Promise<Dimensions>,
	insets = { width: 0, height: 0 },
	flex?: Pick<ImageSettings, 'flexGrow' | 'flexBasis'>,
): Promise<Dimensions> {
	maxWidth -= insets.width;
	maxHeight -= insets.height;
	if (typeof width === 'number') width -= insets.width;
	if (typeof height === 'number') height -= insets.height;
	if (maxWidth <= 0 || maxHeight <= 0)
		throw new Error(
			'Image maxWidth and maxHeight must leave room inside its padding and borders.',
		);
	if (
		(insets.width && width !== 'auto' && width <= 0) ||
		(insets.height && height !== 'auto' && height <= 0)
	)
		throw new Error(
			'Image width and height must leave room inside its padding and borders.',
		);
	if (width === 'auto' || height === 'auto') {
		const natural = await dimensions();
		if (natural.width <= 0 || natural.height <= 0)
			throw new Error('Image dimensions must be greater than zero.');
		const ratio = natural.width / natural.height;
		if (width === 'auto')
			width = height === 'auto' ? natural.width : height * ratio;
		if (height === 'auto') height = width / ratio;
	}
	const scale = Math.min(1, maxWidth / width, maxHeight / height);
	return {
		// A height cap must not give back space allocated by the row.
		width:
			(flex?.flexGrow || flex?.flexBasis !== undefined
				? Math.min(width, maxWidth)
				: width * scale) + insets.width,
		height: height * scale + insets.height,
	};
}

function fraction(value: string, start: string, end: string) {
	if (value === start) return 0;
	if (value === 'center') return 0.5;
	if (value === end) return 1;
	if (/^[+-]?(?:\d+\.?\d*|\.\d+)%$/.test(value))
		return Number.parseFloat(value) / 100;
	throw new Error(`Invalid objectPosition: ${value}`);
}

/** Percentages align corresponding points, including when the artwork overflows. */
export function positionFractions(objectPosition = 'center') {
	let [horizontal, vertical = 'center', extra] = objectPosition
		.trim()
		.split(/\s+/);
	if (extra) throw new Error(`Invalid objectPosition: ${objectPosition}`);
	if (
		horizontal === 'top' ||
		horizontal === 'bottom' ||
		vertical === 'left' ||
		vertical === 'right'
	) {
		if (horizontal.endsWith('%') || vertical.endsWith('%'))
			throw new Error(`Invalid objectPosition: ${objectPosition}`);
		[horizontal, vertical] = [vertical, horizontal];
	}
	return {
		px: fraction(horizontal, 'left', 'right'),
		py: fraction(vertical, 'top', 'bottom'),
	};
}

export async function imagePlacement(
	{ objectFit: fit = 'fill', objectPosition }: ImageSettings,
	width: number,
	height: number,
	dimensions: () => Promise<Dimensions>,
) {
	const { px, py } = positionFractions(objectPosition);
	if (fit === 'fill') return { x: 0, y: 0, width, height, clip: false };
	const natural = await dimensions();
	if (natural.width <= 0 || natural.height <= 0)
		throw new Error('Image dimensions must be greater than zero.');
	const sx = width / natural.width;
	const sy = height / natural.height;
	const scale = {
		contain: Math.min(sx, sy),
		cover: Math.max(sx, sy),
		none: 1,
		'scale-down': Math.min(1, sx, sy),
	}[fit];
	if (scale === undefined) throw new Error(`Invalid objectFit: ${fit}`);
	const w = scale === sx ? width : natural.width * scale;
	const h = scale === sy ? height : natural.height * scale;
	const x = (width - w) * px;
	const y = (height - h) * py;
	return {
		x,
		y,
		width: w,
		height: h,
		clip: x < 0 || y < 0 || x + w > width || y + h > height,
	};
}
