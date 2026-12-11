import type { HeadingLevel } from './headings.ts';
import { points } from './length.ts';
import type {
	AutoLinkBehavior,
	ColorInput,
	FontFaceOptions,
	RGBAColor,
	RGBColor,
	TextDecorationLine,
} from './types.ts';
import { convertColor, parseLink } from './util.ts';

export type {
	HeadingStyle as DeltaHeadingStyle,
	Headings as DeltaHeadings,
} from './headings.ts';

export interface DeltaAttributes {
	bold?: boolean;
	italic?: boolean;
	cursive?: boolean;
	underline?: boolean;
	strike?: boolean;
	color?: ColorInput;
	link?: string;
	list?: 'ordered' | 'bullet';
	indent?: number;
	width?: number | string;
	height?: number | string;
	alt?: string;
	type?: string;
	[key: string]: unknown;
}

export function runStyle(
	run: DeltaAttributes,
	heading?: FontFaceOptions,
	decoration?: TextDecorationLine,
) {
	const bold = run.bold ?? heading?.fontWeight === 'bold';
	const italic =
		run.cursive === true || (run.italic ?? heading?.fontStyle === 'italic');
	return {
		fontWeight: bold ? 'bold' : 'normal',
		fontStyle: italic ? 'italic' : 'normal',
		underline: run.underline ?? decoration?.includes('underline') ?? false,
		strike: run.strike ?? decoration?.includes('line-through') ?? false,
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
	ops: DeltaOperation[];
}

export interface ParsedLineBlock {
	type: 'line';
	segments: { text: string; attributes: DeltaAttributes }[];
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
	if (behavior === 'none') return segments;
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

export function parseDeltaColor(
	value: unknown,
): RGBColor | RGBAColor | undefined {
	if (typeof value === 'string') {
		const hex = value.trim();
		if (/^#[0-9a-f]{3}$/i.test(hex))
			return convertColor(hex.replace(/[0-9a-f]/gi, '$&$&'));
		if (/^#(?:[0-9a-f]{6}|[0-9a-f]{8})$/i.test(hex)) return convertColor(hex);
	} else if (
		Array.isArray(value) &&
		(value.length === 3 || value.length === 4) &&
		[...value].every(
			(channel) => Number.isFinite(channel) && channel >= 0 && channel <= 255,
		)
	) {
		return value as RGBColor | RGBAColor;
	}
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
	ops: DeltaOperation[],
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
		const attributes = op?.attributes ?? {};
		if (typeof insert === 'string') {
			// An image is already a block; consume only its first trailing newline.
			const text =
				afterImage && insert.startsWith('\n') ? insert.slice(1) : insert;
			if (insert.length > 0) afterImage = false;
			const parts = text.split('\n');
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

export function deltaBlocks(delta: QuillDelta | DeltaOperation[]) {
	const ops = Array.isArray(delta) ? delta : delta?.ops;
	return parseDeltaBlocks(Array.isArray(ops) ? ops : []);
}
