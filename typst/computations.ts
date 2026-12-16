import { bundledFontFamily } from '../shared/font-preset.ts';
import { bundledFontBoxEm } from './delta-to-typst.ts';
import type { TypstDocument } from './document.ts';

export type Width =
	| number
	| { ref: string; index: number; field: 'width' | 'height' }
	| { min: [Width, Width] }
	| { sub: [Width, Width, ...Width[]] };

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
		style: {
			fontSize?: number;
			fontWeight?: string;
			fontStyle?: string;
			lineHeight?: number;
		},
		width?: Width,
	) {
		const size = style.fontSize ?? this.#defaults.fontSize;
		const lineHeight = style.lineHeight ?? this.#defaults.lineHeight;
		const leading =
			width === undefined
				? 0
				: Math.max(0, size * (lineHeight - bundledFontBoxEm));
		const args = {
			family: bundledFontFamily,
			size,
			bold: style.fontWeight === 'bold',
			italic: style.fontStyle === 'italic',
			leading,
			hyphenate: !!this.#defaults.language,
			...(width === undefined ? {} : { width }),
		};
		const key = JSON.stringify(args);
		let group = this.#groups.get(key);
		if (!group) {
			const id = `m${this.#groups.size}`;
			group = { id, indices: new Map() };
			this.#groups.set(key, group);
			this.calls[id] = { op: 'measure_labels', args: { ...args, labels: [] } };
		}
		const { id, indices } = group;
		let index = indices.get(label);
		if (index === undefined) {
			index = this.calls[id].args.labels.push(label) - 1;
			indices.set(label, index);
		}
		return {
			width: { ref: id, index, field: 'width' as const },
			points: (field: 'width' | 'height') =>
				`(pdf-lib-computed.${id}.at(${index}).${field} * 1pt)`,
		};
	}
}
