import type { ParsedLineBlock } from './delta.ts';
import { LayoutFitError } from './layout-diagnostics.ts';
import { points } from './length.ts';
import type { OrderedList, UnorderedList } from './nodes.ts';
import type { PageField } from './page-field.ts';
import type {
	FontFaceOptions,
	LinkStyle,
	ListOptions,
	ListSettings,
} from './types.ts';

export function validateListOptions(options: ListOptions) {
	for (const kind of ['orderedList', 'unorderedList'] as const) {
		const style = options[kind];
		if (!style) continue;
		for (const key of ['gap', 'paddingLeft'] as const) {
			const value = points(style[key] ?? 0);
			if (!Number.isFinite(value) || value < 0)
				throw new LayoutFitError(
					`${kind}.${key} must be a finite nonnegative length.`,
					'invalid-geometry',
				);
		}
	}
}

export interface RichTextRun extends FontFaceOptions, LinkStyle {
	text: string;
	href?: string;
}

export type RichText = string | readonly RichTextRun[];
export type ParagraphContent =
	| string
	| readonly (Omit<RichTextRun, 'text'> & { text: string | PageField })[];

/** A nested list belongs to the preceding text item. */
export type ListItem = RichText | OrderedList | UnorderedList;

export function paragraphBlock(
	content: ParagraphContent,
	attributes: ParsedLineBlock['attributes'] = {},
): ParsedLineBlock {
	const runs = typeof content === 'string' ? [{ text: content }] : content;
	return {
		type: 'line',
		attributes,
		pageLabel: runs.some((run) => typeof run.text !== 'string'),
		segments: runs
			.filter((run) => run.text !== '')
			.map(
				({ text, color, fontWeight, fontStyle, textDecorationLine, href }) => ({
					...(typeof text === 'string'
						? { text: text.replace(/\s*\r?\n\s*/g, ' ') }
						: { text: '', pageField: text }),
					attributes: {
						color,
						bold: fontWeight === 'bold',
						italic: fontStyle === 'italic',
						underline: textDecorationLine?.includes('underline'),
						strike: textDecorationLine?.includes('line-through'),
						link: href,
					},
				}),
			),
	};
}

// Inherit typography and marker styles, never the containing box's dimensions.
export function nestedListSettings(
	parent: ListSettings,
	child: ListSettings,
): ListSettings {
	return {
		language: child.language ?? parent.language,
		fontFamily: child.fontFamily ?? parent.fontFamily,
		fontSize: child.fontSize ?? parent.fontSize,
		color: child.color ?? parent.color,
		lineHeight: child.lineHeight ?? parent.lineHeight,
		textAlign: child.textAlign ?? parent.textAlign,
		textDecorationThickness:
			child.textDecorationThickness ?? parent.textDecorationThickness,
		autoLinkBehavior: child.autoLinkBehavior ?? parent.autoLinkBehavior,
		linkStyle: { ...parent.linkStyle, ...child.linkStyle },
		gap: child.gap ?? parent.gap,
		paddingLeft: child.paddingLeft ?? child.padding,
	};
}
