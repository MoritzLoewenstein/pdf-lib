import { deltaHeadingLevel } from './delta.ts';
import { LayoutFitError } from './layout-diagnostics.ts';
import { type Length, pointSettings } from './length.ts';
import { validateMargins } from './margins.ts';
import type { Resolved } from './node-settings.ts';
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
	const fontSize = style?.fontSize ?? bodySize * scales[level];
	if (!Number.isFinite(fontSize) || fontSize <= 0)
		throw new LayoutFitError(
			`H${level} fontSize must be finite and positive.`,
			'invalid-geometry',
		);
	return {
		fontSize,
		fontWeight: style?.fontWeight ?? ('bold' as const),
		fontStyle: style?.fontStyle ?? ('normal' as const),
		marginTop: style?.marginTop ?? fontSize * 0.6,
		marginBottom: style?.marginBottom ?? fontSize * 0.3,
	};
}

export function textSettings(settings: TextSettings): TextSettings {
	return {
		...settings,
		headingLevel: deltaHeadingLevel(settings.headingLevel),
		width: settings.width ?? 'fit-content',
		color: settings.color ?? '#000000',
		textAlign: settings.textAlign ?? 'left',
		writingMode: settings.writingMode ?? 'horizontal-tb',
	};
}

export function applyTextDefaults(
	settings: Resolved<TextSettings>,
	{ fontSize, headings }: { fontSize: number; headings?: Headings },
	inheritBottomMargin: boolean,
) {
	const level = settings.headingLevel;
	if (level === undefined) {
		settings.fontSize ??= fontSize;
		settings.fontWeight ??= 'normal';
		return;
	}
	const style = headingStyle(level, fontSize, {
		...headings?.[level],
		fontSize: settings.fontSize ?? headings?.[level]?.fontSize,
	});
	settings.fontSize = style.fontSize;
	settings.fontWeight ??= style.fontWeight;
	settings.fontStyle ??= style.fontStyle;
	settings.marginTop ??= style.marginTop;
	if (inheritBottomMargin) settings.marginBottom = style.marginBottom;
	settings.breakAfter ??= 'avoid';
}
