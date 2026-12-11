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
