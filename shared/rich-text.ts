import type { ParsedLineBlock } from './delta.ts';
import type { ColorInput } from './types.ts';

export interface RichTextRun {
	text: string;
	color?: ColorInput;
	bold?: boolean;
	italic?: boolean;
	underline?: boolean;
	strikethrough?: boolean;
	link?: string;
}

export type RichText = string | readonly RichTextRun[];

/** An item and its optional nested lists, independent of the PDF engine. */
export class ListItem {
	readonly content: RichText;
	readonly children: readonly {
		type: 'ordered' | 'unordered';
		items: readonly ListItem[];
	}[];

	constructor(content: RichText, children: ListItem['children'] = []) {
		this.content = content;
		this.children = children;
	}
}

export function paragraphBlock(
	content: RichText,
	attributes: ParsedLineBlock['attributes'] = {},
): ParsedLineBlock {
	const runs = typeof content === 'string' ? [{ text: content }] : content;
	return {
		type: 'line',
		attributes,
		segments: runs
			.filter((run) => run.text.length)
			.map(({ text, color, bold, italic, underline, strikethrough, link }) => ({
				text: text.replace(/\s*\r?\n\s*/g, ' '),
				attributes: {
					color,
					bold,
					italic,
					underline,
					strike: strikethrough,
					link,
				},
			})),
	};
}

export function listBlocks(
	items: readonly ListItem[],
	type: 'ordered' | 'unordered',
	indent = 0,
): ParsedLineBlock[] {
	return items.flatMap((item) => [
		paragraphBlock(item.content, {
			list: type === 'ordered' ? 'ordered' : 'bullet',
			indent,
		}),
		...item.children.flatMap((child) =>
			listBlocks(child.items, child.type, indent + 1),
		),
	]);
}
