import type { HeadingLevel } from './headings.ts';
import { points } from './length.ts';
import type { OrderedList, UnorderedList } from './nodes.ts';
import type { Reference } from './reference.ts';
import type {
	AutoLinkBehavior,
	ColorInput,
	FontFaceOptions,
	TextDecorationLine,
} from './types.ts';
import { parseColor, parseLink } from './util.ts';

export interface DeltaAttributes {
	bold?: boolean;
	italic?: boolean;
	cursive?: boolean;
	underline?: boolean;
	strike?: boolean;
	/** Imported Quill colors outside the supported formats inherit the surrounding style. */
	color?: ColorInput | string;
	link?: string;
	list?: 'ordered' | 'bullet';
	indent?: number;
	width?: number | string;
	height?: number | string;
	/** Image description. In the Typst renderer's PDF/UA-1 mode, '' marks a decorative image. */
	alt?: string;
	[key: string]: unknown;
}

export function decorationLines(value: TextDecorationLine) {
	switch (value) {
		case 'none':
			return { underline: false, strike: false };
		case 'underline':
			return { underline: true, strike: false };
		case 'line-through':
			return { underline: false, strike: true };
		case 'underline line-through':
		case 'line-through underline':
			return { underline: true, strike: true };
		default:
			throw new Error(`Invalid textDecorationLine: ${value}`);
	}
}

export function runStyle(
	run: DeltaAttributes,
	heading?: FontFaceOptions,
	decoration?: TextDecorationLine,
) {
	const bold = run.bold ?? heading?.fontWeight === 'bold';
	const italic =
		run.cursive === true || (run.italic ?? heading?.fontStyle === 'italic');
	const lines =
		decoration === undefined ? undefined : decorationLines(decoration);
	return {
		fontWeight: bold ? 'bold' : 'normal',
		fontStyle: italic ? 'italic' : 'normal',
		underline: run.underline ?? lines?.underline ?? false,
		strike: run.strike ?? lines?.strike ?? false,
	} as const;
}

export interface DeltaImageInsert {
	image: string;
}

export interface DeltaOperation {
	insert: string | DeltaImageInsert | Record<string, unknown>;
	attributes?: DeltaAttributes;
}

export interface QuillDelta {
	ops: readonly DeltaOperation[];
}

export interface ParsedLineBlock {
	type: 'line';
	id?: string;
	pageLabel?: boolean;
	sublists?: { index: number; list: OrderedList | UnorderedList }[];
	segments: {
		text: string;
		pageField?: Reference;
		attributes: DeltaAttributes;
	}[];
	attributes: DeltaAttributes;
}

export interface ParsedImageBlock {
	type: 'image';
	source: string;
	attributes: DeltaAttributes;
}

export function autoLinkSegments(
	segments: ParsedLineBlock['segments'],
	behavior: AutoLinkBehavior = 'linkUnstyled',
): (ParsedLineBlock['segments'][number] & {
	autoLink?: Exclude<AutoLinkBehavior, 'none'>;
})[] {
	if (behavior === 'none' || !segments.some(({ text }) => text.includes('://')))
		return segments;
	return segments.flatMap((segment) => {
		const { text, attributes } = segment;
		if (attributes.link !== undefined) return [segment];
		const parts: ReturnType<typeof autoLinkSegments> = [];
		let start = 0;
		for (const { 0: match, index } of text.matchAll(
			/(?<![\p{L}\p{N}_])https?:\/\/[^\s<>"“”]+/giu,
		)) {
			let end = match.length;
			let parens = [...match].reduce(
				(n, char) => n + (char === '(' ? 1 : char === ')' ? -1 : 0),
				0,
			);
			// Leave sentence punctuation and enclosing parentheses outside the link.
			while (
				/[.,!?;:'’]/.test(match[end - 1]) ||
				(match[end - 1] === ')' && parens < 0)
			) {
				if (match[--end] === ')') parens++;
			}
			const link = parseLink(match.slice(0, end));
			if (!link) continue;
			if (index > start)
				parts.push({ text: text.slice(start, index), attributes });
			parts.push({
				text: link,
				attributes: { ...attributes, link },
				autoLink: behavior,
			});
			start = index + end;
		}
		if (!start) return [segment];
		if (start < text.length)
			parts.push({ text: text.slice(start), attributes });
		return parts;
	});
}

export function deltaHeadingLevel(
	value: unknown,
	headingStartLevel: HeadingLevel = 1,
): HeadingLevel | undefined {
	const level =
		typeof value === 'number' || typeof value === 'string'
			? Number(value)
			: NaN;
	return Number.isInteger(level) && level >= 1 && level <= 6
		? (Math.min(6, level + headingStartLevel - 1) as HeadingLevel)
		: undefined;
}

export function deltaDimension(value: unknown): number | null {
	if (typeof value === 'string') {
		const normalized = value.trim();
		const numeric = Number(normalized);
		value = Number.isNaN(numeric) ? points(normalized) : numeric;
	}
	return typeof value === 'number' && Number.isFinite(value) && value > 0
		? value
		: null;
}

export function parseDeltaBlocks(
	ops: readonly DeltaOperation[],
): (ParsedLineBlock | ParsedImageBlock)[] {
	const blocks: (ParsedLineBlock | ParsedImageBlock)[] = [];
	let segments: ParsedLineBlock['segments'] = [];
	let afterImage = false;
	const pushLine = (attributes: DeltaAttributes = {}) => {
		blocks.push({ type: 'line', segments, attributes });
		segments = [];
	};

	for (const op of ops) {
		const insert = op?.insert;
		let attributes = op?.attributes ?? {};
		if (attributes.color !== undefined && !parseColor(attributes.color))
			attributes = { ...attributes, color: undefined };
		if (typeof insert === 'string') {
			// An image is already a block; consume only its first trailing newline.
			const text =
				afterImage && insert.startsWith('\n') ? insert.slice(1) : insert;
			if (insert.length > 0) afterImage = false;
			const parts = text.replaceAll('\t', '    ').split('\n');
			for (const [index, part] of parts.entries()) {
				if (part.length > 0) segments.push({ text: part, attributes });
				if (index < parts.length - 1) pushLine(attributes);
			}
		} else if (insert && typeof insert.image === 'string' && insert.image) {
			if (segments.length > 0) pushLine();
			blocks.push({ type: 'image', source: insert.image, attributes });
			afterImage = true;
		}
	}
	if (segments.length > 0) pushLine();
	return blocks;
}

export function deltaBlocks(delta: QuillDelta | readonly DeltaOperation[]) {
	return parseDeltaBlocks('ops' in delta ? delta.ops : delta);
}
