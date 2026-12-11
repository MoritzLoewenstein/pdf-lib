import { type Length, points } from './length.ts';

const paperSizes = {
	a3: ['297mm', '420mm'],
	a4: ['210mm', '297mm'],
	a5: ['148mm', '210mm'],
	b4: ['250mm', '353mm'],
	b5: ['176mm', '250mm'],
	'jis-b4': ['257mm', '364mm'],
	'jis-b5': ['182mm', '257mm'],
	letter: ['8.5in', '11in'],
	legal: ['8.5in', '14in'],
	ledger: ['11in', '17in'],
} as const satisfies Record<string, readonly [Length, Length]>;

type Paper = keyof typeof paperSizes;
type Direction = 'portrait' | 'landscape';
type AbsoluteLength = Exclude<Length, number>;

/** Named paper, optionally oriented, or absolute dimensions in width/height order. */
export type PageSize =
	| Paper
	| Direction
	| `${Paper} ${Direction}`
	| `${Direction} ${Paper}`
	| Length
	| `${AbsoluteLength} ${AbsoluteLength}`
	| readonly [width: Length, height: Length];

export interface PageOptions {
	size?: PageSize;
	orientation?: never;
}

export type PageDimensions = readonly [width: number, height: number];

export function pageDimensions(size: PageSize = 'a4'): PageDimensions {
	let dimensions: readonly (number | string)[];
	if (typeof size === 'string') {
		const words = size.trim().toLowerCase().split(/\s+/);
		const [first, second] = words;
		const [paper, direction] =
			first === 'portrait' || first === 'landscape'
				? [second ?? 'a4', first]
				: [first, second];
		if (
			words.length <= 2 &&
			(direction === undefined ||
				direction === 'portrait' ||
				direction === 'landscape') &&
			Object.hasOwn(paperSizes, paper)
		) {
			const [width, height] = paperSizes[paper as Paper];
			dimensions =
				direction === 'landscape' ? [height, width] : [width, height];
		} else dimensions = words.length === 1 ? [first, first] : words;
	} else dimensions = typeof size === 'number' ? [size, size] : size;

	const [width, height] = dimensions.map(points);
	if (
		dimensions.length !== 2 ||
		![width, height].every(
			(value) => Number.isFinite(value) && value > 0 && value <= 14_400,
		)
	) {
		throw new RangeError(
			'Use a named page size or absolute dimensions greater than 0 and at most 14,400 pt.',
		);
	}
	return [width, height];
}
