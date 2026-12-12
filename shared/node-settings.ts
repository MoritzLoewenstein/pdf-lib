import {
	type Length,
	nodeLengthKeys,
	type PointSettings,
	pointSettings,
} from './length.ts';
import { fixedMargin, validateMargins } from './margins.ts';
import type {
	DeltaSettings,
	ImageSettings,
	LinkStyle,
	NodeSettings,
	RowSettings,
} from './types.ts';

type Box = NodeSettings<Length | 'fit-content' | 'auto', Length | 'auto'>;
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
	return {
		...s,
		width: s.width ?? 100,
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

export function stretches(
	alignItems: RowSettings['alignItems'],
	alignSelf: NodeSettings['alignSelf'],
) {
	return !alignSelf || alignSelf === 'auto'
		? alignItems === 'stretch'
		: alignSelf === 'stretch';
}

export function imageSettings(settings: ImageSettings) {
	const fallback =
		settings.maxWidth !== undefined || settings.maxHeight !== undefined
			? 'auto'
			: 100;
	return pointSettings(
		{
			...settings,
			width: settings.width ?? fallback,
			height: settings.height ?? fallback,
		} satisfies ImageSettings,
		'width',
		'height',
	);
}

export function richTextSettings(settings: DeltaSettings): DeltaSettings &
	Required<Pick<DeltaSettings, 'color' | 'lineHeight' | 'textAlign'>> & {
		linkStyle: Required<LinkStyle>;
	} {
	return {
		...settings,
		color: settings.color ?? '#000000',
		linkStyle: {
			color: settings.linkStyle?.color ?? '#1a0dab',
			textDecorationLine: settings.linkStyle?.textDecorationLine ?? 'underline',
		},
		lineHeight: settings.lineHeight ?? 1.2,
		textAlign: settings.textAlign ?? 'left',
	};
}
