import type { HeadingLevel } from './headings.ts';
import type { ColorInput, RGBAColor, RGBColor } from './types.ts';
import { convertColor } from './util.ts';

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
	size?: number | string;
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

const QUILL_SIZE_MULTIPLIERS = { small: 0.75, large: 1.5, huge: 2 } as const;

export function deltaHeadingLevel(
	value: unknown,
	headingLevelMax: HeadingLevel = 1,
): HeadingLevel | undefined {
	const level =
		typeof value === 'number' || typeof value === 'string'
			? Number(value)
			: NaN;
	return Number.isInteger(level) && level >= 1 && level <= 6
		? (Math.min(6, level + headingLevelMax - 1) as HeadingLevel)
		: undefined;
}

export function deltaDimension(value: unknown): number | null {
	if (typeof value === 'string') {
		const normalized = value.trim().toLowerCase();
		const px = normalized.match(/^(\d+(?:\.\d+)?)px$/);
		value = Number(px ? px[1] : normalized);
	}
	return typeof value === 'number' && Number.isFinite(value) && value > 0
		? value
		: null;
}

export function deltaFontSize(size: unknown, fallback: number): number {
	if (typeof size === 'string') {
		const normalized = size.trim().toLowerCase();
		if (Object.hasOwn(QUILL_SIZE_MULTIPLIERS, normalized)) {
			return (
				fallback *
				QUILL_SIZE_MULTIPLIERS[
					normalized as keyof typeof QUILL_SIZE_MULTIPLIERS
				]
			);
		}
	}
	return deltaDimension(size) ?? fallback;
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
