import { deltaDimension, deltaHeadingLevel } from './delta.ts';
import { type Length, pointSettings } from './length.ts';
import { validateMargins } from './margins.ts';
import type { FontFaceOptions, TextSettings } from './types.ts';

export type HeadingLevel = 1 | 2 | 3 | 4 | 5 | 6;
export interface HeadingStyle extends FontFaceOptions {
	fontSize?: Length;
	marginTop?: Length;
	marginBottom?: Length;
}
export type Headings = Partial<Record<HeadingLevel, HeadingStyle>>;
const scales: Record<HeadingLevel, number> = {
	1: 1.6,
	2: 1.4,
	3: 1.25,
	4: 1.15,
	5: 1.05,
	6: 1,
};

export function headingStyle(
	level: HeadingLevel,
	bodySize: number,
	input?: HeadingStyle,
) {
	const style =
		input && pointSettings(input, 'fontSize', 'marginTop', 'marginBottom');
	validateMargins(style?.marginTop, style?.marginBottom);
	const fontSize = deltaDimension(style?.fontSize) ?? bodySize * scales[level];
	return {
		fontSize,
		fontWeight: style?.fontWeight ?? ('bold' as const),
		fontStyle: style?.fontStyle ?? ('normal' as const),
		marginTop:
			style?.marginTop === 0
				? 0
				: (deltaDimension(style?.marginTop) ?? fontSize * 0.6),
		marginBottom:
			style?.marginBottom === 0
				? 0
				: (deltaDimension(style?.marginBottom) ?? fontSize * 0.3),
	};
}

export function textSettings(
	settings: TextSettings,
	bodyFontSize: number,
	headings?: Headings,
): TextSettings {
	const defaults: TextSettings = {
		...settings,
		width: settings.width ?? 'fit-content',
		fontSize: settings.fontSize ?? bodyFontSize,
		fontWeight: settings.fontWeight ?? 'normal',
		color: settings.color ?? '#000000',
		textAlign: settings.textAlign ?? 'left',
		writingMode: settings.writingMode ?? 'horizontal-tb',
	};
	const level = deltaHeadingLevel(settings.headingLevel);
	if (level === undefined) return { ...defaults, headingLevel: undefined };
	const style = headingStyle(level, bodyFontSize, {
		...headings?.[level],
		fontSize: settings.fontSize ?? headings?.[level]?.fontSize,
	});
	return {
		...defaults,
		headingLevel: level,
		fontSize: style.fontSize,
		fontWeight: settings.fontWeight ?? style.fontWeight,
		fontStyle: settings.fontStyle ?? style.fontStyle,
		marginTop: settings.marginTop ?? style.marginTop,
		marginBottom: settings.marginBottom ?? style.marginBottom,
		breakAfter: settings.breakAfter ?? 'avoid',
	};
}
