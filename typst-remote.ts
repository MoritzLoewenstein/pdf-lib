import * as shared from './shared/index.ts';
import type { RendererOptions as LocalOptions } from './typst/document.ts';
import { SourceDocument } from './typst/source.ts';

export { rasterInfo } from './shared/image-source.ts';
export type {
	CellSettings,
	ColorInput,
	ColumnSettings,
	ContentsEntry,
	DeltaOperation,
	DeltaSettings,
	FontPreset,
	GridSettings,
	ImageSettings,
	Length,
	ListSettings,
	NodeSettings,
	PageOptions,
	PageSettings,
	PageSize,
	ParagraphContent,
	ParagraphSettings,
	ParagraphStyle,
	QuillDelta,
	Reference,
	RichText,
	RichTextRun,
	RowSettings,
	SvgSettings,
	TableOfContentsSettings,
	TableSettings,
	TextContent,
} from './shared/index.ts';
export { points, Ref } from './shared/index.ts';

/** Reference a file saved in the dashboard for the key used to render this request. */
export function keyFile(name: string) {
	if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}$/.test(name))
		throw new TypeError('Invalid key file name');
	return `key-file:${name}`;
}

export type TextSettings = shared.TextSettings & { linkFactory?: never };
export type HeadingSettings = Omit<TextSettings, 'headingLevel'>;

export type RendererOptions = Omit<
	LocalOptions,
	'wasmUrl' | 'directWasmUrl'
> & {
	/** Send HTTPS URLs instead of bytes. The server authorizes each URL against the API key. */
	delegateResources?: boolean;
	wasmUrl?: never;
	fonts?: never;
};

// Keep shared mutable containers behind a nominal boundary in both directions.
// Narrowing `add` on a subclass would still allow mutation through a shared alias.
let unwrap: <T>(value: Wrapped<T>) => T;
class Wrapped<T> {
	// TypeScript emits only `#private` for #value, erasing T in consumer declarations.
	declare protected readonly wrappedType: T;
	readonly #value: T;
	constructor(value: T) {
		this.#value = value;
	}
	static {
		unwrap = (value) => value.#value;
	}
}

export class Node extends Wrapped<shared.Node> {
	constructor(settings?: shared.NodeSettings) {
		super(new shared.Node(settings));
	}
}

function leaf<A extends unknown[], T extends shared.Node>(
	create: new (...args: A) => T,
): new (
	...args: A
) => Wrapped<T> {
	return class extends Wrapped<T> {
		constructor(...args: A) {
			super(new create(...args));
		}
	};
}

export class Text extends Wrapped<shared.Text<shared.TextContent>> {
	constructor(text: shared.TextContent, settings?: TextSettings) {
		super(new shared.Text(text, settings));
	}
}
export class Paragraph extends leaf(
	shared.Paragraph<shared.ParagraphContent>,
) {}
function heading(create: typeof shared.H1) {
	return leaf<[text: string, settings?: HeadingSettings], shared.Text>(create);
}
export class H1 extends heading(shared.H1) {}
export class H2 extends heading(shared.H2) {}
export class H3 extends heading(shared.H3) {}
export class H4 extends heading(shared.H4) {}
export class H5 extends heading(shared.H5) {}
export class H6 extends heading(shared.H6) {}
export class Image extends leaf(shared.Image) {}
export class Svg extends leaf(shared.Svg) {}
export class Delta extends leaf(shared.Delta) {}
export class PageBreak extends leaf(shared.PageBreak) {}

export class Link extends Wrapped<shared.Link> {
	constructor(text: string, settings: TextSettings & { href: string }) {
		if (typeof text !== 'string')
			throw new TypeError('Use Ref.pageLink instead of a Link factory.');
		super(new shared.Link(text, settings));
	}
}

class Container extends Wrapped<shared.Column | shared.Row | shared.Page> {
	readonly #children: Node[] = [];
	get children(): readonly Node[] {
		return this.#children;
	}
	add(...nodes: Node[]) {
		unwrap(this).add(...nodes.map((node) => unwrap(node)));
		this.#children.push(...nodes);
		return this;
	}
	removeLastNode() {
		unwrap(this).removeLastNode();
		return this.#children.pop();
	}
}

function container<S>(
	create: new (settings?: S) => shared.Column | shared.Row | shared.Page,
): {
	new (settings?: S): Container;
	new (children: readonly Node[], settings?: S): Container;
} {
	return class extends Container {
		constructor(settings?: S);
		constructor(children: readonly Node[], settings?: S);
		constructor(first?: S | readonly Node[], settings?: S) {
			super(new create(Array.isArray(first) ? settings : (first as S)));
			if (Array.isArray(first)) this.add(...first);
		}
	};
}
export class Column extends container<shared.ColumnSettings>(shared.Column) {}
export class Row extends container<shared.RowSettings>(shared.Row) {}
export class Page extends container<shared.PageSettings>(shared.Page) {}

export type ListItem = shared.RichText | OrderedList | UnorderedList;
function listItems(items: readonly ListItem[]) {
	return items.map((item) => (item instanceof Wrapped ? unwrap(item) : item));
}
export class OrderedList extends Wrapped<shared.OrderedList> {
	constructor(items: readonly ListItem[], settings?: shared.ListSettings) {
		super(new shared.OrderedList(listItems(items), settings));
	}
}
export class UnorderedList extends Wrapped<shared.UnorderedList> {
	constructor(items: readonly ListItem[], settings?: shared.ListSettings) {
		super(new shared.UnorderedList(listItems(items), settings));
	}
}

export class Cell extends Wrapped<shared.Cell> {
	constructor(content: shared.RichText | Node, settings?: shared.CellSettings) {
		if (content instanceof shared.Node)
			throw new TypeError('Use a remote node in a remote Cell.');
		super(
			new shared.Cell(
				content instanceof Wrapped ? unwrap(content) : content,
				settings,
			),
		);
	}
}
export class Grid extends Wrapped<shared.Grid> {
	declare private readonly gridBrand: never;
	constructor(cells: readonly Cell[], settings: shared.GridSettings) {
		super(
			new shared.Grid(
				cells.map((cell) => unwrap(cell)),
				settings,
			),
		);
	}
}
export class Table extends Wrapped<shared.Table> {
	constructor(cells: readonly Cell[], settings: shared.TableSettings) {
		super(
			new shared.Table(
				cells.map((cell) => unwrap(cell)),
				settings,
			),
		);
	}
}

export type TableOfContentsFactory = (
	context: Parameters<shared.TableOfContentsFactory>[0],
) => Grid | null;
export class TableOfContents extends Wrapped<shared.TableOfContents> {
	constructor(
		layout: shared.TableOfContentsSettings | TableOfContentsFactory = {},
	) {
		super(
			typeof layout === 'function'
				? new shared.TableOfContents((context) => {
						const grid = layout(context);
						return grid === null ? null : unwrap(grid);
					})
				: new shared.TableOfContents(layout),
		);
	}
}

export class Renderer<Direct extends boolean = boolean> {
	readonly #document: SourceDocument;
	#firstFooter?: Node;
	#pending?: ReturnType<SourceDocument['source']>;
	constructor(options: RendererOptions & { direct?: Direct } = {}) {
		this.#document = new SourceDocument(options);
	}
	get contentWidth() {
		return this.#document.contentWidth;
	}
	get pageWidth() {
		return this.#document.pageWidth;
	}
	get pageHeight() {
		return this.#document.pageHeight;
	}
	add(...nodes: Node[]) {
		this.#document.add(...nodes.map((node) => unwrap(node)));
		return this;
	}
	addPage(
		content: Node | (Direct extends true ? never : () => Node | Promise<Node>),
		options?: shared.PageOptions,
	) {
		this.#document.addPage(
			typeof content === 'function'
				? async () => unwrap(await content())
				: unwrap(content),
			options,
		);
		return this;
	}
	setHeader(node: Node, options?: shared.HeaderOptions) {
		this.#document.setHeader(unwrap(node), options);
		return this;
	}
	setFooter(
		node: Node,
		{ firstPage, ...options }: shared.FooterOptions & { firstPage?: Node } = {},
	) {
		this.#firstFooter = firstPage;
		this.#document.setFooter(unwrap(node), options);
		return this;
	}
	setEndOfDocument(node: Node) {
		this.#document.setEndOfDocument(unwrap(node));
		return this;
	}
	/** Register synchronously. The first custom font sets the default family; fontFamily is an alias. */
	addFont(source: string | Uint8Array, options?: { fontFamily?: string }) {
		return this.#document.addFont(source, options);
	}
	/** For metadata-only HTTP lookups, try the first 4 KiB before fetching the full image. */
	getImageDimensions(source: string, options?: { byteRange?: boolean }) {
		return this.#document.getImageDimensions(source, options);
	}
	getSvgDimensions(source: string) {
		return this.#document.getSvgDimensions(source);
	}
	/** Build a multipart request body without compiling or sending it. */
	async toFormData(): Promise<FormData> {
		this.#pending ??= this.#document
			.source(this.#firstFooter && unwrap(this.#firstFooter))
			.finally(() => {
				this.#pending = undefined;
			});
		const result = await this.#pending;
		const form = new FormData();
		const { fontPreset, styles, resources, fonts } = result;
		form.set(
			'manifest',
			JSON.stringify({ version: 2, fontPreset, styles, resources, fonts }),
		);
		// Multipart parsers can strip directories from filenames. Keep paths in field names.
		for (const [path, bytes] of Object.entries(result.files))
			form.set(path, new Blob([new Uint8Array(bytes)]));
		for (const bytes of result.uploads)
			form.append('font', new Blob([new Uint8Array(bytes)]));
		if ('direct' in result) {
			form.set(
				'document.json',
				new Blob([result.direct], { type: 'application/json' }),
				'document.json',
			);
			return form;
		}
		const { source, computations } = result;
		form.set(
			'main.typ',
			new Blob([source], { type: 'text/plain' }),
			'main.typ',
		);
		form.set(
			'computations.json',
			new Blob([JSON.stringify(computations)], { type: 'application/json' }),
			'computations.json',
		);
		return form;
	}
}
