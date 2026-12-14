import {
	type DeltaOperation,
	deltaBlocks,
	type ParsedLineBlock,
	type QuillDelta,
} from './delta.ts';
import { points } from './length.ts';
import { validateMargins } from './margins.ts';
import {
	type PageField,
	type PageNumberOptions,
	pageDigits,
	type TextContent,
} from './page-field.ts';
import {
	type ListItem,
	type ParagraphContent,
	paragraphBlock,
	type RichText,
} from './rich-text.ts';
import {
	type Cell,
	type GridSettings,
	gridTracks,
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
	declare private readonly nodeBrand: never;
	readonly settings: Readonly<
		ColumnSettings | TextSettings | ImageSettings | PageBreakSettings
	>;
	constructor(settings?: NodeSettings);
	/** @internal */
	constructor(settings?: ColumnSettings);
	constructor(settings: ColumnSettings = {}) {
		const { marginTop, marginBottom } = settings;
		validateMargins(
			marginTop === 'auto' ? 0 : points(marginTop ?? 0),
			points(marginBottom ?? 0),
		);
		this.settings = settings;
	}
}

class Container extends Node {
	readonly #children: Node[];
	constructor(
		first: ColumnSettings | readonly Node[],
		settings?: ColumnSettings,
	) {
		const hasChildren = Array.isArray(first);
		super(hasChildren ? settings : (first as ColumnSettings));
		this.#children = hasChildren ? [...first] : [];
	}
	get children(): readonly Node[] {
		return this.#children;
	}
	add(...nodes: Node[]): this {
		this.#children.push(...nodes);
		return this;
	}
	removeLastNode() {
		return this.#children.pop();
	}
}

export class Column extends Container {
	declare readonly settings: Readonly<ColumnSettings>;
	constructor(settings?: ColumnSettings);
	constructor(children: readonly Node[], settings?: ColumnSettings);
	constructor(
		first: ColumnSettings | readonly Node[] = {},
		settings?: ColumnSettings,
	) {
		super(first, settings);
	}
}
export class Row extends Container {
	declare readonly settings: Readonly<RowSettings>;
	constructor(settings?: RowSettings);
	constructor(children: readonly Node[], settings?: RowSettings);
	constructor(
		first: RowSettings | readonly Node[] = {},
		settings?: RowSettings,
	) {
		super(first, settings);
	}
}
export class Page extends Container {
	static number(options: PageNumberOptions = {}): PageField {
		const minDigits = pageDigits(options);
		return minDigits === undefined
			? { field: 'pageNumber' }
			: { field: 'pageNumber', minDigits };
	}
	static total(): PageField {
		return { field: 'totalPages' };
	}
	declare readonly settings: Readonly<PageSettings>;
	constructor(settings?: PageSettings);
	constructor(children: readonly Node[], settings?: PageSettings);
	constructor(
		first: PageSettings | readonly Node[] = {},
		settings?: PageSettings,
	) {
		super(first, settings);
	}
}
export class PageBreak extends Node {
	declare readonly settings: Readonly<PageBreakSettings>;
	constructor(settings: PageBreakSettings = {}) {
		super();
		this.settings = settings;
	}
}

export class Text<T extends TextContent = string> extends Node {
	declare readonly settings: Readonly<TextSettings>;
	readonly text: T;
	constructor(text: T, settings: TextSettings = {}) {
		super({
			marginTop: settings.marginTop,
			marginBottom: settings.marginBottom,
		});
		this.settings = settings;
		this.text = typeof text === 'string' ? text : structuredClone(text);
	}
}
export type HeadingSettings = Omit<TextSettings, 'headingLevel'>;
export class H1 extends Text {
	constructor(text: string, settings?: HeadingSettings) {
		super(text, { ...settings, headingLevel: 1 });
	}
}
export class H2 extends Text {
	constructor(text: string, settings?: HeadingSettings) {
		super(text, { ...settings, headingLevel: 2 });
	}
}
export class H3 extends Text {
	constructor(text: string, settings?: HeadingSettings) {
		super(text, { ...settings, headingLevel: 3 });
	}
}
export class H4 extends Text {
	constructor(text: string, settings?: HeadingSettings) {
		super(text, { ...settings, headingLevel: 4 });
	}
}
export class H5 extends Text {
	constructor(text: string, settings?: HeadingSettings) {
		super(text, { ...settings, headingLevel: 5 });
	}
}
export class H6 extends Text {
	constructor(text: string, settings?: HeadingSettings) {
		super(text, { ...settings, headingLevel: 6 });
	}
}

export class Image extends Node {
	declare readonly settings: Readonly<ImageSettings>;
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
	declare readonly settings: Readonly<SvgSettings>;
	constructor(source: string, settings: SvgSettings = {}) {
		super(source, settings);
	}
}

export class RichTextFlow<
	S extends DeltaSettings = DeltaSettings,
> extends Node {
	declare readonly settings: Readonly<S>;
	/** @internal */
	readonly blocks: ReturnType<typeof deltaBlocks>;
	protected constructor(blocks: ReturnType<typeof deltaBlocks>, settings: S) {
		super(settings);
		this.blocks = blocks;
	}
}
export class Delta extends RichTextFlow {
	readonly operations: readonly DeltaOperation[];
	constructor(
		delta: QuillDelta | readonly DeltaOperation[],
		settings: DeltaSettings = {},
	) {
		const operations = structuredClone('ops' in delta ? delta.ops : delta);
		super(deltaBlocks(operations), settings);
		this.operations = operations;
	}
}
export class Paragraph<
	T extends ParagraphContent = RichText,
> extends RichTextFlow<ParagraphSettings> {
	readonly content: T;
	constructor(content: T, settings: ParagraphSettings = {}) {
		if (typeof content !== 'string') content = structuredClone(content);
		super([paragraphBlock(content)], settings);
		this.content = content;
	}
}
class List extends RichTextFlow<ListSettings> {
	readonly items: readonly ListItem[];
	/** @internal */
	declare readonly blocks: ParsedLineBlock[];
	constructor(
		items: readonly ListItem[],
		settings: ListSettings,
		list: 'ordered' | 'bullet',
	) {
		items = items.map((item) =>
			Array.isArray(item) ? structuredClone(item) : item,
		);
		const blocks: ParsedLineBlock[] = [];
		for (const [index, item] of items.entries()) {
			if (item instanceof List) {
				const parent = blocks.at(-1);
				if (!parent)
					throw new TypeError('A nested list requires a preceding text item.');
				parent.sublists ??= [];
				parent.sublists.push({ index, list: item });
			} else blocks.push(paragraphBlock(item, { list }));
		}
		super(blocks, settings);
		this.items = items;
	}
}
export class OrderedList extends List {
	constructor(items: readonly ListItem[], settings: ListSettings = {}) {
		super(items, settings, 'ordered');
	}
}
export class UnorderedList extends List {
	constructor(items: readonly ListItem[], settings: ListSettings = {}) {
		super(items, settings, 'bullet');
	}
}

export class Grid extends Node {
	declare readonly settings: Readonly<GridSettings>;
	/** @internal Resolve cell insets independently for every placement. */
	readonly resolveTracks: ReturnType<typeof gridTracks>;
	constructor(cells: readonly Cell[], settings: GridSettings) {
		super(settings);
		this.resolveTracks = gridTracks(cells, settings, this instanceof Table);
	}
}
export class Table extends Grid {
	declare readonly settings: Readonly<TableSettings>;
	constructor(cells: readonly Cell[], settings: TableSettings) {
		super(cells, settings);
	}
}
