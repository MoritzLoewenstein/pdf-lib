import { validateBackgroundImage } from './background.ts';
import {
	boxValues,
	gapValues,
	type Length,
	nodeLengthKeys,
	type Percentage,
	type PointSettings,
	pointSettings,
	points,
} from './length.ts';
import { fixedMargin, resolveMargins, validateMargins } from './margins.ts';
import type {
	DeltaSettings,
	ImageSettings,
	LinkStyle,
	ListSettings,
	NodeSettings,
	RowSettings,
} from './types.ts';

type Box = NodeSettings<
	Length | Percentage | 'fit-content' | 'auto',
	Length | 'auto'
>;
export type Resolved<
	S extends Box = Box,
	K extends keyof S = never,
> = PointSettings<
	S & Required<Pick<S, K | 'marginBottom'>>,
	(typeof nodeLengthKeys)[number]
>;

// Box shorthands are already converted to points by boxValues.
const scalarKeys = nodeLengthKeys.filter(
	(key) => key !== 'padding' && key !== 'borderRadius',
);

export function nodeSettings(
	input: Box &
		Partial<
			Record<Exclude<(typeof nodeLengthKeys)[number], keyof Box>, Length>
		>,
) {
	validateBackgroundImage(input.backgroundImage);
	const [top, right, bottom, left] = boxValues(input.padding, 'padding', 0);
	const [tl, tr, br, bl] = boxValues(input.borderRadius, 'borderRadius');
	const s = pointSettings(input, ...scalarKeys);
	if (tr !== undefined) {
		s.borderTopRightRadius ??= tr;
		s.borderBottomRightRadius ??= br;
		s.borderBottomLeftRadius ??= bl;
	}
	validateMargins(fixedMargin(s.marginTop), s.marginBottom);
	if (s.flex !== undefined) {
		s.flexGrow ??= s.flex;
		s.flexBasis ??= 0;
	} else if (s.flexGrow && s.width === undefined) s.flexBasis ??= 0;
	return {
		...s,
		padding: top,
		borderRadius: tl,
		width: s.width === 'auto' ? undefined : s.width,
		marginBottom: s.marginBottom ?? 0,
		paddingLeft: s.paddingLeft ?? left,
		paddingRight: s.paddingRight ?? right,
		paddingTop: s.paddingTop ?? top,
		paddingBottom: s.paddingBottom ?? bottom,
	};
}

export function rowSettings({ gap, ...settings }: RowSettings) {
	const [row, column] = gapValues(gap);
	return {
		...settings,
		rowGap: settings.rowGap ?? row,
		columnGap: settings.columnGap ?? column,
		alignItems: settings.alignItems ?? 'stretch',
		justifyContent: settings.justifyContent ?? 'space-between',
		flexWrap: settings.flexWrap ?? 'nowrap',
	};
}

export function alignment(
	alignItems: RowSettings['alignItems'],
	alignSelf: NodeSettings['alignSelf'],
) {
	return !alignSelf || alignSelf === 'auto' ? alignItems : alignSelf;
}

export function imageSettings(settings: ImageSettings) {
	if (
		settings.info &&
		![settings.info.width, settings.info.height].every(
			(n) => Number.isFinite(n) && n > 0,
		)
	)
		throw new RangeError('Image info must have positive finite dimensions.');
	const flex =
		!!(settings.flexGrow ?? settings.flex) || settings.flexBasis !== undefined;
	const fallback =
		settings.maxWidth !== undefined || settings.maxHeight !== undefined
			? 'auto'
			: 100;
	const { width, height, ...box } = pointSettings(
		{
			...settings,
			objectFit: settings.objectFit ?? (flex ? 'contain' : undefined),
			width: settings.width ?? fallback,
			height: settings.height ?? fallback,
		} satisfies ImageSettings,
		'width',
		'height',
	);
	// Only an explicit numeric width contributes a basis for flexGrow.
	return {
		width,
		height,
		box: {
			...box,
			...(settings.info && { info: { orientation: 1, ...settings.info } }),
			width:
				settings.width !== undefined && width !== 'auto' ? width : undefined,
		},
	};
}

export function richTextSettings(
	settings: DeltaSettings & ListSettings,
): DeltaSettings &
	ListSettings &
	Required<Pick<DeltaSettings, 'color' | 'textAlign'>> & {
		linkStyle: Required<LinkStyle>;
	} {
	const image =
		settings.image?.margin === undefined
			? settings.image
			: { ...settings.image, ...resolveMargins(settings.image) };
	if (image) {
		for (const key of [
			'marginTop',
			'marginRight',
			'marginBottom',
			'marginLeft',
			'maxWidth',
			'maxHeight',
		] as const) {
			if (image[key] === undefined) continue;
			const value = points(image[key]);
			const cap = key === 'maxWidth' || key === 'maxHeight';
			if (!Number.isFinite(value) || (cap ? value <= 0 : value < 0))
				throw new RangeError(
					`image.${key} must be a finite ${cap ? 'positive' : 'nonnegative'} length.`,
				);
		}
	}
	return {
		...settings,
		image,
		color: settings.color ?? '#000000',
		linkStyle: {
			color: settings.linkStyle?.color ?? '#1a0dab',
			textDecorationLine: settings.linkStyle?.textDecorationLine ?? 'underline',
		},
		textAlign: settings.textAlign ?? 'left',
	};
}
