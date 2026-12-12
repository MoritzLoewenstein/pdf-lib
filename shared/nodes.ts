import { type DeltaOperation, deltaBlocks, type QuillDelta } from './delta.ts';
import type { HeadingLevel } from './headings.ts';
import { points } from './length.ts';
import { validateMargins } from './margins.ts';
import {
	type ListItem,
	listBlocks,
	paragraphBlock,
	type RichText,
} from './rich-text.ts';
import {
	type GridCell,
	type GridSettings,
	gridTracks,
	type TableCell,
	type TableSettings,
} from './table.ts';
import type {
	ColumnSettings,
	DeltaSettings,
	ImageSettings,
	ListSettings,
	NodeSettings,
	PageBreakSettings,
	PageSettings,
	ParagraphSettings,
	RowSettings,
	SvgSettings,
	TextSettings,
} from './types.ts';

/** Authored content only. Each occurrence gets its own layout at render time. */
export class Node {
	readonly settings: NodeSettings | ImageSettings;
	constructor(settings: NodeSettings = {}) {
		const { marginTop, marginBottom } = settings;
		validateMargins(
			marginTop === 'auto' ? 0 : points(marginTop ?? 0),
			points(marginBottom ?? 0),
		);
		this.settings = settings;
	}
}

class Container extends Node {
	readonly children: Node[] = [];
	addNode(node: Node): this {
		this.children.push(node);
		return this;
	}
	addNodes(nodes: readonly Node[]): this {
		for (const node of nodes) this.addNode(node);
		return this;
	}
	get nodeLength() {
		return this.children.length;
	}
	get lastNode() {
		return this.children.at(-1);
	}
	removeLastNode() {
		return this.children.pop();
	}
}

export class Column extends Container {
	declare readonly settings: ColumnSettings;
	constructor(settings: ColumnSettings = {}) {
		super(settings);
	}
}
export class Row extends Container {
	declare readonly settings: RowSettings;
	constructor(settings: RowSettings = {}) {
		super(settings);
	}
}
export class Page extends Column {
	declare readonly settings: PageSettings;
	constructor(settings: PageSettings = {}) {
		super(settings);
	}
	get size() {
		return this.settings.size ?? 'a4';
	}
}
export class PageBreak extends Node {
	readonly skipIfEmpty: boolean;
	constructor({ skipIfEmpty = true }: PageBreakSettings = {}) {
		super();
		this.skipIfEmpty = skipIfEmpty;
	}
}

export class Text extends Node {
	declare readonly settings: TextSettings;
	readonly text: string;
	constructor(text: string, settings: TextSettings = {}) {
		super(settings);
		this.text = text;
	}
}
export class Heading extends Text {
	constructor(level: HeadingLevel, text: string, settings: TextSettings = {}) {
		super(text, { ...settings, headingLevel: level });
	}
}
function heading(level: HeadingLevel) {
	return class extends Heading {
		constructor(text: string, settings?: TextSettings) {
			super(level, text, settings);
		}
	};
}
export const [H1, H2, H3, H4, H5, H6] = ([1, 2, 3, 4, 5, 6] as const).map(
	heading,
);

export class Image extends Node {
	declare readonly settings: ImageSettings;
	readonly source: string;
	constructor(source: string, settings: ImageSettings = {}) {
		super({
			marginTop: settings.marginTop,
			marginBottom: settings.marginBottom,
		});
		this.settings = settings;
		this.source = source;
	}
}
export class Svg extends Image {
	declare readonly settings: SvgSettings;
	constructor(source: string, settings: SvgSettings = {}) {
		super(source, settings);
	}
}

export class RichTextFlow extends Node {
	declare readonly settings: DeltaSettings;
	readonly blocks: ReturnType<typeof deltaBlocks>;
	protected constructor(
		blocks: ReturnType<typeof deltaBlocks>,
		settings: DeltaSettings,
	) {
		super(settings);
		this.blocks = blocks;
	}
}
export class Delta extends RichTextFlow {
	constructor(
		delta: QuillDelta | DeltaOperation[],
		settings: DeltaSettings = {},
	) {
		super(deltaBlocks(delta), settings);
	}
}
export class Paragraph extends RichTextFlow {
	constructor(content: RichText, settings: ParagraphSettings = {}) {
		super([paragraphBlock(content)], settings);
	}
}
export class OrderedList extends RichTextFlow {
	constructor(items: readonly ListItem[], settings: ListSettings = {}) {
		super(listBlocks(items, 'ordered'), settings);
	}
}
export class UnorderedList extends RichTextFlow {
	constructor(items: readonly ListItem[], settings: ListSettings = {}) {
		super(listBlocks(items, 'unordered'), settings);
	}
}

export class Grid extends Node {
	declare readonly settings: GridSettings;
	/** @internal Resolve cell insets independently for every placement. */
	readonly resolveTracks: ReturnType<typeof gridTracks>;
	constructor(cells: readonly GridCell[], settings: GridSettings) {
		super(settings);
		this.resolveTracks = gridTracks(cells, settings, this instanceof Table);
	}
}
export class Table extends Grid {
	declare readonly settings: TableSettings;
	constructor(cells: readonly TableCell[], settings: TableSettings) {
		super(cells, settings);
	}
}
