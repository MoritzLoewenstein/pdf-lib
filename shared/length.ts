const pointsPerUnit = {
	pt: 1,
	px: 72 / 96,
	mm: 72 / 25.4,
	cm: 72 / 2.54,
	in: 72,
	pc: 12,
	q: 72 / 101.6,
};

type Unit = keyof typeof pointsPerUnit;
type UnitLength = `${number}${Unit}`;
export type Length = number | UnitLength;

/** Resolve an absolute length into PDF points. Invalid input becomes NaN. */
export function points(value: number | string): number {
	if (typeof value === 'number') return value;
	const match =
		/^([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)\s*(pt|px|mm|cm|in|pc|q)$/i.exec(
			value,
		);
	return match
		? Number(match[1]) * pointsPerUnit[match[2].toLowerCase() as Unit]
		: NaN;
}

export const nodeLengthKeys = [
	'flexBasis',
	'width',
	'height',
	'minHeight',
	'maxWidth',
	'maxHeight',
	'marginTop',
	'marginBottom',
	'padding',
	'paddingTop',
	'paddingRight',
	'paddingBottom',
	'paddingLeft',
	'borderRadius',
	'borderTopLeftRadius',
	'borderTopRightRadius',
	'borderBottomRightRadius',
	'borderBottomLeftRadius',
	'columnGap',
	'rowGap',
	'gap',
	'fontSize',
	'textDecorationThickness',
] as const;

export type PointSettings<T, K> = {
	[P in keyof T]: P extends K ? Exclude<T[P], UnitLength> : T[P];
};

/** Normalize selected settings without converting keywords or unrelated strings. */
export function pointSettings<T extends object, K extends keyof T>(
	settings: T,
	...keys: K[]
): PointSettings<T, K> {
	const result = { ...settings };
	for (const key of keys) {
		const value = settings[key];
		if (
			typeof value === 'string' &&
			!(key === 'marginTop' && value === 'auto') &&
			!(
				(key === 'width' || key === 'height') &&
				(value === 'auto' || value === 'fit-content')
			)
		)
			Object.assign(result, { [key]: points(value) });
	}
	return result as PointSettings<T, K>;
}
