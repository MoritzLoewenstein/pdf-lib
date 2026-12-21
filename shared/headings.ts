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
	if (
		settings.lineClamp !== undefined &&
		(!Number.isSafeInteger(settings.lineClamp) || settings.lineClamp < 1)
	)
		throw new LayoutFitError(
			'lineClamp must be a positive integer.',
			'invalid-geometry',
		);
	return {
		...settings,
		...(settings.lineClamp && {
			textOverflow: settings.textOverflow ?? 'ellipsis',
		}),
		headingLevel: deltaHeadingLevel(settings.headingLevel),
		width: settings.width ?? 'fit-content',
		color: settings.color ?? '#000000',
		textAlign: settings.textAlign ?? 'left',
		writingMode: settings.writingMode ?? 'horizontal-tb',
	};
}

export function transformText(
	text: string,
	{ textTransform, lang }: TextSettings,
) {
	switch (textTransform) {
		case 'uppercase':
			return text.toLocaleUpperCase(lang);
		case 'lowercase':
			return text.toLocaleLowerCase(lang);
		case 'capitalize': {
			const words = new Intl.Segmenter(lang, { granularity: 'word' });
			return Array.from(words.segment(text), ({ segment, isWordLike }) =>
				isWordLike
					? segment.replace(/^\p{L}/u, (letter) =>
							letter.toLocaleUpperCase(lang),
						)
					: segment,
			).join('');
		}
		default:
			return text;
	}
}

const trims = ['none', 'trim-start', 'trim-end', 'trim-both'] as const;
type Trim = (typeof trims)[number];
const edges = {
	auto: { top: 'ascender', bottom: 'descender' },
	text: { top: 'ascender', bottom: 'descender' },
	'text text': { top: 'ascender', bottom: 'descender' },
	'text alphabetic': { top: 'ascender', bottom: 'baseline' },
	'cap text': { top: 'cap-height', bottom: 'descender' },
	'cap alphabetic': { top: 'cap-height', bottom: 'baseline' },
	'ex text': { top: 'x-height', bottom: 'descender' },
	'ex alphabetic': { top: 'x-height', bottom: 'baseline' },
} as const;
type Edge = keyof typeof edges;

export interface TextBoxSettings {
	/** CSS text-box subset. Trimming changes outer edges, not baseline spacing. */
	textBox?: 'normal' | Trim | Edge | `${Trim} ${Edge}` | `${Edge} ${Trim}`;
	/** Which outer lines to trim. Defaults to none. */
	textBoxTrim?: Trim;
	/** Font metrics for trimmed edges. Defaults to auto (ascender and descender). */
	textBoxEdge?: Edge;
}

export function resolveTextBox(
	{ textBox, textBoxTrim, textBoxEdge }: TextBoxSettings,
	defaults?: TextBoxSettings,
) {
	let trim = defaults?.textBoxTrim ?? 'none';
	let edge = defaults?.textBoxEdge ?? 'auto';
	if (textBox !== undefined) {
		const parts = textBox.split(' ');
		const explicit = trims.find((t) => parts[0] === t || parts.at(-1) === t);
		trim = explicit ?? (textBox === 'normal' ? 'none' : 'trim-both');
		if (explicit) parts.splice(parts.indexOf(explicit), 1);
		edge =
			textBox === 'normal' || !parts.length
				? 'auto'
				: (parts.join(' ') as Edge);
		if (!Object.hasOwn(edges, edge))
			throw new RangeError(`Unsupported textBox: ${textBox}`);
	}
	if (textBoxTrim !== undefined && !trims.includes(textBoxTrim))
		throw new RangeError(`Unsupported textBoxTrim: ${textBoxTrim}`);
	if (textBoxEdge !== undefined && !Object.hasOwn(edges, textBoxEdge))
		throw new RangeError(`Unsupported textBoxEdge: ${textBoxEdge}`);
	return { textBoxTrim: textBoxTrim ?? trim, textBoxEdge: textBoxEdge ?? edge };
}

export function textEdges({ textBoxTrim, textBoxEdge }: TextBoxSettings) {
	if (!textBoxTrim || textBoxTrim === 'none') return;
	const { top, bottom } = edges[textBoxEdge ?? 'auto'];
	return {
		top: textBoxTrim === 'trim-end' ? undefined : top,
		bottom: textBoxTrim === 'trim-start' ? undefined : bottom,
	};
}

export function applyTextDefaults(
	settings: Resolved<TextSettings>,
	defaults: TextBoxSettings & {
		fontSize: number;
		headings?: Headings;
	},
	inheritBottomMargin: boolean,
) {
	const { fontSize, headings } = defaults;
	Object.assign(settings, resolveTextBox(settings, defaults));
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
