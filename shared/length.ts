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
type UnitLength = '0' | `${number}${Unit}`;
export type Length = number | UnitLength;
type Pair = `${UnitLength} ${UnitLength}`;
export type Gap = Length | Pair | readonly [Length, Length];
export type BoxLengths =
	Gap | `${Pair} ${Pair}` | readonly [Length, Length, Length, Length];
export type Percentage = `${number}%`;

export function isPercentage(
	value: unknown,
	signed = false,
): value is Percentage {
	return (
		typeof value === 'string' &&
		(signed || !value.startsWith('-')) &&
		/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?%$/i.test(value) &&
		Number.isFinite(Number(value.slice(0, -1)))
	);
}

export function relativePoints(value: number | Percentage, available: number) {
	return typeof value === 'number'
		? value
		: available * (Number(value.slice(0, -1)) / 100);
}

/** Resolve an absolute length into PDF points. Invalid input becomes NaN. */
export function points(value: number | string): number {
	if (typeof value === 'number') return value;
	if (typeof value !== 'string') return NaN;
	if (value === '0') return 0;
	const match =
		/^([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)(pt|px|mm|cm|in|pc|q)$/i.exec(
			value,
		);
	return match
		? Number(match[1]) * pointsPerUnit[match[2].toLowerCase() as Unit]
		: NaN;
}

function lengthValues(
	value: BoxLengths,
	name: 'padding' | 'borderRadius' | 'gap' | 'margin',
): readonly number[] {
	if (typeof value === 'number') return [value];
	const parts = typeof value === 'string' ? value.trim().split(/\s+/) : value;
	if (typeof value === 'string' && parts.length === 1)
		return [points(parts[0])];
	if (parts.length !== 2 && (name === 'gap' || parts.length !== 4))
		throw new RangeError(
			`${name} requires ${name === 'gap' ? 'one or two' : 'one, two or four'} lengths.`,
		);
	const values = parts.map(points);
	if (values.some((n) => !Number.isFinite(n) || n < 0))
		throw new RangeError(`${name} requires finite nonnegative lengths.`);
	return values;
}

export function boxValues(
	value: BoxLengths | undefined,
	name: 'padding' | 'borderRadius' | 'margin',
	fallback?: number,
) {
	if (value === undefined)
		return fallback === undefined
			? []
			: [fallback, fallback, fallback, fallback];
	const values = lengthValues(value, name);
	// A single radius is already the fallback for every corner. Validate it once.
	if (name === 'borderRadius' && values.length === 1) return values;
	const [a, b = a, c = a, d = b] = values;
	return [a, b, c, d];
}

export function gapValues(value: Gap = 0) {
	const [row, column = row] = lengthValues(value, 'gap');
	return [row, column];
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
	'letterSpacing',
	'textDecorationThickness',
] as const;

export type PointSettings<T, K> = {
	[P in keyof T]: P extends K
		? Exclude<T[P], UnitLength | `${string} ${string}` | readonly Length[]>
		: T[P];
};

/** Normalize selected settings without converting keywords or unrelated strings. */
export function pointSettings<T extends object, K extends keyof T>(
	settings: T,
	...keys: K[]
): PointSettings<T, K> {
	const result = { ...settings };
	// Most nodes specify only a few of the possible length properties.
	const selected: readonly (keyof T)[] = keys;
	for (const key in result) {
		const value = result[key];
		if (
			typeof value === 'string' &&
			selected.includes(key) &&
			!(
				(key === 'width' || key === 'maxWidth' || key === 'flexBasis') &&
				isPercentage(value)
			) &&
			!(key === 'marginTop' && value === 'auto') &&
			!(
				(key === 'width' || key === 'height') &&
				(value === 'auto' || value === 'fit-content')
			)
		)
			Reflect.set(result, key, points(value));
	}
	return result as PointSettings<T, K>;
}
