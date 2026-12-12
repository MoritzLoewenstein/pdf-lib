import {
	type DeltaOperation,
	deltaBlocks,
	type ParsedLineBlock,
	type QuillDelta,
} from './delta.ts';
import type { HeadingLevel } from './headings.ts';
import { points } from './length.ts';
import { validateMargins } from './margins.ts';
import { type ListItem, paragraphBlock, type RichText } from './rich-text.ts';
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

export class Text extends Node {
	declare readonly settings: Readonly<TextSettings>;
	readonly text: string;
	constructor(text: string, settings: TextSettings = {}) {
		super({
			marginTop: settings.marginTop,
			marginBottom: settings.marginBottom,
		});
		this.settings = settings;
		this.text = text;
	}
}
type HeadingSettings = Omit<TextSettings, 'headingLevel'>;
function heading(
	level: HeadingLevel,
): new (
	text: string,
	settings?: HeadingSettings,
) => Text {
	return class extends Text {
		constructor(text: string, settings?: HeadingSettings) {
			super(text, { ...settings, headingLevel: level });
		}
	};
}
export const [H1, H2, H3, H4, H5, H6] = ([1, 2, 3, 4, 5, 6] as const).map(
	heading,
);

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
	readonly blocks: ReturnType<typeof deltaBlocks>;
	protected constructor(blocks: ReturnType<typeof deltaBlocks>, settings: S) {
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
export class Paragraph extends RichTextFlow<ParagraphSettings> {
	constructor(content: RichText, settings: ParagraphSettings = {}) {
		super([paragraphBlock(content)], settings);
	}
}
class List extends RichTextFlow<ListSettings> {
	declare readonly blocks: ParsedLineBlock[];
	constructor(
		items: readonly ListItem[],
		settings: ListSettings,
		list: 'ordered' | 'bullet',
	) {
		const blocks: ParsedLineBlock[] = [];
		for (const item of items) {
			if (item instanceof List) {
				const parent = blocks.at(-1);
				if (!parent)
					throw new TypeError('A nested list requires a preceding text item.');
				if (!item.blocks.length) continue;
				parent.sublists ??= [];
				parent.sublists.push(item);
			} else blocks.push(paragraphBlock(item, { list }));
		}
		super(blocks, settings);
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
