import { boxValues, points } from './length.ts';
import type { PageMargins } from './types.ts';

export function resolveMargins(options: PageMargins, fallback = 0) {
	const [top, right, bottom, left] = boxValues(
		options.margin,
		'margin',
		fallback,
	);
	return {
		marginTop: points(options.marginTop ?? top),
		marginRight: points(options.marginRight ?? right),
		marginBottom: points(options.marginBottom ?? bottom),
		marginLeft: points(options.marginLeft ?? left),
	};
}

/** Auto margins claim free space only after measuring the column. */
export function fixedMargin(value: number | 'auto' = 0) {
	return value === 'auto' ? 0 : value;
}

/** Margins are nonnegative, so adjoining siblings take the larger one. */
export function validateMargins(top?: number, bottom?: number) {
	for (const margin of [top, bottom]) {
		if (margin !== undefined && (!Number.isFinite(margin) || margin < 0)) {
			throw new RangeError('Vertical margins must be finite and nonnegative.');
		}
	}
}
