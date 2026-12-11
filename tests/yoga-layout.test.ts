import { expect, it } from 'vitest';
import { layoutGrid, layoutRow } from '../yoga/layout.ts';

it('keeps fractional child widths and distributes only surplus space', () => {
	const widths = [12.25, 24.5, 15.75];
	expect(layoutRow(100, 4, false, false, widths)).toEqual([
		{ left: 0, line: 0 },
		{ left: 16.25, line: 0 },
		{ left: 44.75, line: 0 },
	]);
	expect(layoutRow(100, 4, true, false, widths)).toEqual([
		{ left: 0, line: 0 },
		{ left: 36, line: 0 },
		{ left: 84.25, line: 0 },
	]);
	expect(layoutRow(50, 4, true, false, widths)).toEqual([
		{ left: 0, line: 0 },
		{ left: 16.25, line: 0 },
		{ left: 44.75, line: 0 },
	]);
});

it('includes the gap when wrapping and identifies zero-height flex lines', () => {
	expect(layoutRow(100, 5, false, true, [110, 50, 45, 1])).toEqual([
		{ left: 0, line: 0 },
		{ left: 0, line: 1 },
		{ left: 55, line: 1 },
		{ left: 0, line: 2 },
	]);
});

it('keeps grid columns stable when measured heights size the auto rows', () => {
	const columns = [96, { fr: 2 }, { fr: 1 }];
	const rows = ['auto', 28, 'auto'] as const;
	const cells = [11, 23, 17, 19, 45, 10, 30, 12, 14].map((height) => ({
		height,
		colSpan: 1,
	}));
	const probe = layoutGrid(
		300,
		columns,
		rows,
		12,
		8,
		cells.map((cell) => ({ ...cell, height: 0 })),
	);
	const measured = layoutGrid(300, columns, rows, 12, 8, cells);
	const horizontal = [
		{ left: 0, width: 96 },
		{ left: 108, width: 120 },
		{ left: 240, width: 60 },
	];
	expect(probe.map(({ left, width }) => ({ left, width }))).toEqual([
		...horizontal,
		...horizontal,
		...horizontal,
	]);
	// The 45pt cell must not grow the fixed 28pt row. The renderer can compare
	// its measured height with the returned track to diagnose that overflow.
	expect(measured).toEqual(
		[
			{ top: 0, height: 23 },
			{ top: 31, height: 28 },
			{ top: 67, height: 30 },
		].flatMap((row) => horizontal.map((column) => ({ ...row, ...column }))),
	);
});
