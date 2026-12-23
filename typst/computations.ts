import { bundledFontFamily } from '../shared/font-preset.ts';
import type { TextBoxSettings } from '../shared/headings.ts';
import { bundledFontBoxEm, bundledLeading } from './delta-to-typst.ts';
import type { TypstDocument } from './document.ts';

export type Width =
	| number
	| { ref: string; index: number; field: 'width' | 'height' }
	| { min: [Width, Width] }
	| { sub: [Width, Width, ...Width[]] };

export interface ImageSizeCall {
	op: 'image_size';
	args: { path: string };
}

export interface LabelCall {
	op: 'measure_labels';
	args: {
		labels: string[];
		family: string;
		size: number;
		bold: boolean;
		italic: boolean;
		width?: Width;
		leading: number;
		hyphenate: boolean;
	};
}

export class LabelBatch {
	readonly calls: Record<string, LabelCall> = {};
	readonly rowFunctions = new Map<string, string>();
	readonly cellWidths = new Map<number, Set<string>>();
	readonly stackFunctions = new Map<string, string>();
	readonly stacks = new Map<string, number>();
	#groups = new Map<string, { id: string; indices: Map<string, number> }>();

	#defaults: TypstDocument;
	constructor(defaults: TypstDocument) {
		this.#defaults = defaults;
	}

	measure(
		label: string,
		style: TextBoxSettings & {
			fontSize?: number;
			fontWeight?: string;
			fontStyle?: string;
			lineHeight?: number;
		},
		width?: Width,
	) {
		const size = style.fontSize ?? this.#defaults.fontSize;
		const lineHeight = style.lineHeight ?? this.#defaults.lineHeight;
		// Measure wrapping once with the worker's natural font boxes. Scale only
		// the resulting height, so different line heights can share the batch.
		const scale = lineHeight / bundledFontBoxEm;
		const bold = style.fontWeight === 'bold';
		const italic = style.fontStyle === 'italic';
		const key = `${size}:${bold}:${italic}:${width === undefined ? '' : JSON.stringify(width)}`;
		let group = this.#groups.get(key);
		if (!group) {
			const id = `m${this.#groups.size}`;
			group = { id, indices: new Map() };
			this.#groups.set(key, group);
			this.calls[id] = {
				op: 'measure_labels',
				args: {
					family: bundledFontFamily,
					size,
					bold,
					italic,
					leading: 0,
					hyphenate: !!this.#defaults.lang,
					width,
					labels: [],
				},
			};
		}
		const { id, indices } = group;
		let index = indices.get(label);
		if (index === undefined) {
			index = this.calls[id].args.labels.push(label) - 1;
			indices.set(label, index);
		}
		return {
			width: { ref: id, index, field: 'width' as const },
			scale,
			points: (field: 'width' | 'height') => {
				const value = `pdf-lib-computed.${id}.at(${index}).${field}`;
				if (field === 'width') return `(${value} * 1pt)`;
				const leading = size * bundledLeading(style, lineHeight);
				return `(${value} * ${scale}pt${leading ? ` - (${leading}pt)` : ''})`;
			},
		};
	}
}
