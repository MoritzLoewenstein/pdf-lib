import {
	type Length,
	nodeLengthKeys,
	type Percentage,
	type PointSettings,
	pointSettings,
} from './length.ts';
import { fixedMargin, validateMargins } from './margins.ts';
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

export function nodeSettings(
	input: Box &
		Partial<
			Record<Exclude<(typeof nodeLengthKeys)[number], keyof Box>, Length>
		>,
) {
	const s = pointSettings(input, ...nodeLengthKeys);
	validateMargins(fixedMargin(s.marginTop), s.marginBottom);
	if (s.flex !== undefined) {
		s.flexGrow ??= s.flex;
		s.flexBasis ??= 0;
	} else if (s.flexGrow && s.width === undefined) s.flexBasis ??= 0;
	return {
		...s,
		width: s.width === 'auto' ? undefined : s.width,
		marginBottom: s.marginBottom ?? 0,
		paddingLeft: s.paddingLeft ?? s.padding ?? 0,
		paddingRight: s.paddingRight ?? s.padding ?? 0,
		paddingTop: s.paddingTop ?? s.padding ?? 0,
		paddingBottom: s.paddingBottom ?? s.padding ?? 0,
	};
}

export function rowSettings(settings: RowSettings) {
	return {
		...settings,
		columnGap: settings.columnGap ?? settings.gap ?? 0,
		rowGap: settings.rowGap ?? settings.gap ?? 0,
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
	return {
		...settings,
		color: settings.color ?? '#000000',
		linkStyle: {
			color: settings.linkStyle?.color ?? '#1a0dab',
			textDecorationLine: settings.linkStyle?.textDecorationLine ?? 'underline',
		},
		textAlign: settings.textAlign ?? 'left',
	};
}
