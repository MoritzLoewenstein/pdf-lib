import {
	deltaDimension,
	deltaHeadingLevel,
	type parseDeltaBlocks,
} from '../shared/delta.ts';
import {
	applyTextDefaults,
	headingStyle,
	textSettings,
	transformText,
} from '../shared/headings.ts';
import { LayoutNode } from '../shared/layout-node.ts';
import { points } from '../shared/length.ts';
import { fixedMargin } from '../shared/margins.ts';
import {
	imageSettings,
	type Resolved,
	richTextSettings,
	rowSettings,
} from '../shared/node-settings.ts';
import { svgSource } from '../shared/svg.ts';
import type {
	ColumnSettings,
	DeltaSettings,
	ImageSettings,
	PageBreakSettings,
	PageSettings,
	RowSettings,
	SvgSettings,
	TextSettings,
} from '../shared/types.ts';
import type { TypstDocument } from './document.ts';

export class Node extends LayoutNode<TypstDocument, Node> {
	get flowMarginTop(): number {
		return fixedMargin(this.settings.marginTop);
	}
	get flowMarginBottom(): number {
		return this.settings.marginBottom;
	}
	get splittable(): boolean {
		return false;
	}

	// Shared Document hooks. Native placements have no measured geometry in JS.
	get totalHeight(): number {
		throw new Error('Use measure() to obtain native placement dimensions.');
	}
	async prepareForRender(): Promise<void> {}
}

export class PageBreak extends Node {
	readonly skipIfEmpty: boolean;
	constructor({ skipIfEmpty = true }: PageBreakSettings = {}) {
		super();
		this.skipIfEmpty = skipIfEmpty;
	}
}

class Container extends Node {
	declare settings: Resolved & Pick<ColumnSettings, 'breakInside'>;
	readonly #children: Node[] = [];
	get layoutChildren() {
		return this.#children;
	}
	addNode(node: Node) {
		this.#children.push(node.setParent(this));
	}
	get splittable() {
		return this.settings.breakInside !== 'avoid' && this.fixedHeight < 0;
	}
}

export class Column extends Container {
	declare settings: Resolved<ColumnSettings>;
	constructor(settings: ColumnSettings = {}) {
		super(settings);
	}
}

export class Page extends Column {
	constructor(settings: PageSettings = {}) {
		super(settings);
	}
	get splittable() {
		return false;
	}
}

export class Row extends Container {
	declare settings: Resolved<RowSettings, 'columnGap' | 'rowGap'>;
	constructor(settings: RowSettings = {}) {
		super(rowSettings(settings));
	}
}

export class Text extends Node {
	declare settings: Resolved<TextSettings>;
	readonly #literal: string;
	readonly #inheritBottomMargin: boolean;
	constructor(text: string, settings: TextSettings = {}) {
		super(textSettings(settings));
		this.#inheritBottomMargin = settings.marginBottom === undefined;
		this.#literal = transformText(text, settings);
	}
	protected onAttach(renderer: TypstDocument) {
		applyTextDefaults(this.settings, renderer, this.#inheritBottomMargin);
	}
	get text() {
		return (
			this.settings.pageParts?.map((part) => part.text).join('') ??
			this.#literal
		);
	}
	get splittable() {
		return (
			(this.settings.breakInside ??
				(this.settings.headingLevel ? 'avoid' : 'auto')) === 'auto' &&
			this.fixedHeight < 0 &&
			this.settings.writingMode !== 'sideways-lr'
		);
	}
}

export class Image extends Node {
	declare settings: Resolved<ImageSettings, 'width' | 'height'>;
	readonly source: string;
	constructor(source: string, settings: ImageSettings = {}) {
		const { width, height, box } = imageSettings(settings);
		super(box);
		this.source = source;
		this.settings.width = width;
		this.settings.height = height;
	}
}

export class Svg extends Image {
	constructor(source: string, settings: SvgSettings = {}) {
		super(svgSource(source), settings);
		if (settings.objectPosition) this.settings.objectFit ??= 'contain';
	}
}

export class RichTextFlow extends Node {
	declare settings: Resolved<ReturnType<typeof richTextSettings>>;
	readonly blocks: ReturnType<typeof parseDeltaBlocks>;
	readonly #images: Image[] = [];
	constructor(
		blocks: ReturnType<typeof parseDeltaBlocks>,
		settings: DeltaSettings = {},
	) {
		super(richTextSettings(settings));
		this.blocks = blocks;
		for (const block of blocks) {
			if (block.type !== 'image') continue;
			const a = block.attributes;
			this.#images.push(
				new Image(block.source, {
					width: deltaDimension(a.width) ?? 'auto',
					height: deltaDimension(a.height) ?? 'auto',
					maxHeight: settings.image?.maxHeight,
					maxWidth: settings.image?.maxWidth,
					href: a.link,
					alt: a.alt,
				}).setParent(this),
			);
		}
	}
	get layoutChildren() {
		return this.#images;
	}
	get splittable() {
		return true;
	}
	get #fontSize() {
		return this.settings.fontSize ?? this.renderer.fontSize;
	}
	private marginsAt(index: number) {
		const block = this.blocks.at(index);
		if (
			block?.type !== 'line' ||
			!block.segments.length ||
			block.attributes.list === 'ordered' ||
			block.attributes.list === 'bullet'
		)
			return;
		const level = deltaHeadingLevel(
			block.attributes.header,
			this.settings.headingStartLevel,
		);
		if (level)
			return headingStyle(level, this.#fontSize, {
				...this.renderer.headings?.[level],
				...this.settings.headings?.[level],
			});
		return this.settings.paragraph;
	}
	get #blankHeight() {
		return (
			this.#fontSize * (this.settings.lineHeight ?? this.renderer.lineHeight)
		);
	}
	// Carry the first and last paragraph margins in the outer flow.
	get flowMarginTop(): number {
		const first = this.blocks.findIndex(
			(block) => block.type === 'image' || block.segments.length,
		);
		const blanks = first < 0 ? this.blocks.length : first;
		return Math.max(
			super.flowMarginTop,
			blanks * this.#blankHeight +
				(first < 0 ? 0 : points(this.marginsAt(first)?.marginTop ?? 0)),
		);
	}
	get flowMarginBottom(): number {
		for (let i = this.blocks.length - 1; i >= 0; i--) {
			const block = this.blocks[i];
			if (block.type === 'image' || block.segments.length) {
				return (
					super.flowMarginBottom +
					(this.blocks.length - 1 - i) * this.#blankHeight +
					points(this.marginsAt(i)?.marginBottom ?? 0)
				);
			}
		}
		return super.flowMarginBottom;
	}
}
