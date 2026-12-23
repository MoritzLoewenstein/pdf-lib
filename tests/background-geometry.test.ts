import { expect, it } from 'vitest';
import type { BackgroundSettings } from '../index.ts';
import {
	backgroundGrid,
	backgroundPlacement,
	normalizeBackground,
} from '../shared/background.ts';

const natural = { width: 40, height: 20 };

it('defaults page and node images to intrinsic size and repeat from the top left', () => {
	const image = { backgroundImage: 'images/logo.png' };
	const node = normalizeBackground(image);
	expect(node).toEqual({
		size: ['auto', 'auto'],
		x: '0%',
		y: '0%',
		repeatX: true,
		repeatY: true,
	});
	const page = { ...image, margin: 20 };
	expect(normalizeBackground(page)).toEqual(node);
});

it.each([
	['auto', 'top', 30, 0, 40, 20],
	['contain', 'bottom right', 0, 50, 100, 50],
	['cover', '25% 75%', -25, 0, 200, 100],
	['50%', 'right', 50, 37.5, 50, 25],
	['auto 20%', '-10% 125%', -6, 100, 40, 20],
	['20px 30%', '1in -4pt', 72, -4, 15, 30],
	[[30, 'auto'], [5, 'bottom'], 5, 85, 30, 15],
] as const)(
	'places %s at %s relative to the unused space',
	(backgroundSize, backgroundPosition, x, y, width, height) => {
		const settings = normalizeBackground({
			backgroundSize,
			backgroundPosition,
		});
		expect(backgroundPlacement(settings, 100, 100, natural)).toEqual({
			x,
			y,
			width,
			height,
		});
	},
);

it('applies longhands independently after the shorthand', () => {
	expect(
		normalizeBackground({
			backgroundPosition: 'bottom right',
			backgroundPositionX: '4px',
		}),
	).toMatchObject({ x: 3, y: '100%' });
	expect(
		normalizeBackground({
			backgroundPosition: 10,
			backgroundPositionY: '-10%',
		}),
	).toMatchObject({ x: 10, y: '-10%' });
});

it.each([
	['repeat-x', -10, 5, 3, 1],
	['repeat-y', 30, -15, 1, 6],
	['repeat', -10, -15, 3, 6],
	['no-repeat', 30, 5, 1, 1],
] as const)(
	'includes partially visible tiles for %s',
	(backgroundRepeat, x, y, columns, rows) => {
		const background = normalizeBackground({
			backgroundPosition: [30, 5],
			backgroundRepeat,
		});
		const tile = backgroundPlacement(background, 100, 100, natural);
		expect(backgroundGrid(background, tile, 100, 100)).toEqual({
			x,
			y,
			columns,
			rows,
		});
	},
);

it('handles extreme offsets, zero sizes and dense grids', () => {
	const background = normalizeBackground({});
	const tile = { ...natural, x: -1e10 - 2, y: 1e10 + 3 };
	expect(backgroundGrid(background, tile, 100, 100)).toEqual({
		x: -2,
		y: -17,
		columns: 3,
		rows: 6,
	});
	expect(
		backgroundGrid(background, { ...tile, width: 0 }, 100, 100),
	).toBeUndefined();
	expect(
		backgroundGrid(background, { ...tile, x: 0, width: 0.001 }, 100, 100),
	).toMatchObject({ columns: 100000, rows: 6 });
});

it.each([
	{ backgroundPosition: 'top 5%' },
	{ backgroundPosition: 'left right' },
	{ backgroundPositionX: 'bottom' },
	{ backgroundPositionY: Number.NaN },
	{ backgroundSize: 'auto auto auto' },
	{ backgroundSize: '-1%' },
	{ backgroundSize: -1 },
	{ backgroundSize: Infinity },
	{ backgroundRepeat: 'space' },
	{ backgroundRepeat: 'round' },
])('rejects invalid settings %o', (settings) => {
	expect(() => normalizeBackground(settings as BackgroundSettings)).toThrow(
		/background/,
	);
});
