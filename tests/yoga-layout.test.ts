import { expect, it } from 'vitest';
import { layoutRow } from '../yoga/layout.ts';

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
