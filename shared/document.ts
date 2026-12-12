import { LayoutFitError } from './layout-diagnostics.ts';
import { type Length, points } from './length.ts';
import { fixedMargin } from './margins.ts';
import {
	Column,
	Delta,
	Grid,
	Image,
	Node,
	Page,
	PageBreak,
	RichTextFlow,
	Row,
	Svg,
	Text,
} from './nodes.ts';
import {
	type PageDimensions,
	type PageOptions,
	pageDimensions,
} from './page-size.ts';
import type { PageRenderContext } from './renderer.ts';
import type { CellDefaults, GridTracks } from './table.ts';
import type {
	EndOfDocumentBackground,
	FooterOptions,
	HeaderOptions,
	NodeSettings,
} from './types.ts';
import { DEFAULT_DECORATION_MARGIN } from './types.ts';

type PageContent = Node | (() => Node | Promise<Node>);
type Footer = Node | ((context: PageRenderContext) => Node);

interface Layout {
	readonly flowMarginTop: number;
	readonly flowMarginBottom: number;
	readonly settings: { marginTop?: number | 'auto' };
	readonly totalHeight: number;
	prepareForRender(): Promise<void>;
}

type Backend<N extends Layout> = {
	Node: new (settings: NodeSettings) => N;
	Text: new (
		text: string,
		settings: Text['settings'],
	) => N & { lines: string[] };
	Column: new (settings: Column['settings']) => N & { addNode(child: N): void };
	Row: new (settings: Row['settings']) => N & { addNode(child: N): void };
	Page: new (settings: Page['settings']) => N & { addNode(child: N): void };
	PageBreak: new (settings: PageBreak) => N;
	Image: new (source: string, settings: Image['settings']) => N;
	Svg: new (source: string, settings: Svg['settings']) => N;
	RichTextFlow: new (
		blocks: RichTextFlow['blocks'],
		settings: RichTextFlow['settings'],
	) => N;
	GridLayout: new (grid: Grid, tracks: GridTracks) => N;
	justifyDeltaToParent: boolean;
};

export abstract class CustomNode<N> extends Node {
	readonly engine: new (
		settings: NodeSettings,
	) => N;
	readonly create: (layout: (node: Node) => N) => N;
	protected constructor(
		engine: new (settings: NodeSettings) => N,
		create: (layout: (node: Node) => N) => N,
	) {
		super();
		this.engine = engine;
		this.create = create;
	}
}

export abstract class Document<N extends Layout> {
	abstract readonly gridCell?: CellDefaults['gridCell'];
	abstract readonly tableCell?: CellDefaults['tableCell'];
	readonly #backend: Backend<N>;
	readonly #body: (Node | { content: PageContent; size: PageDimensions })[] =
		[];
	protected readonly pageSize: PageDimensions;
	protected header?: { node: Node; options: HeaderOptions };
	protected footer?: { node: Footer; options: FooterOptions };
	protected end?: { node: Node; background?: EndOfDocumentBackground };

	protected constructor(backend: Backend<N>, size: PageOptions['size']) {
		this.#backend = backend;
		this.pageSize = pageDimensions(size);
	}
	addNode(node: Node): this {
		if (node instanceof Page) return this.addPage(node, node);
		this.#body.push(node);
		return this;
	}
	addPage(content: PageContent, { size }: PageOptions = {}): this {
		this.#body.push({
			content,
			size: size === undefined ? this.pageSize : pageDimensions(size),
		});
		return this;
	}
	setHeader(node: Node, options: HeaderOptions = {}): this {
		this.header = { node, options };
		return this;
	}
	setFooter(node: Footer, options: FooterOptions = {}): this {
		this.footer = { node, options };
		return this;
	}
	setEndOfDocument(node: Node, background?: EndOfDocumentBackground): this {
		this.end = { node, background };
		return this;
	}

	protected abstract attach(layout: N): N;
	protected place(root: Node): N {
		const engine = this.#backend;
		const defaults = this;
		const ancestors: Node[] = [];
		function build(node: Node): N {
			if (node instanceof Text)
				return new engine.Text(node.text, node.settings);
			if (node instanceof RichTextFlow) {
				const settings = node.settings;
				const defaultWidth =
					node instanceof Delta &&
					settings.width === undefined &&
					!(engine.justifyDeltaToParent && settings.textAlign === 'justify');
				return new engine.RichTextFlow(
					node.blocks,
					defaultWidth ? { ...settings, width: 525 } : settings,
				);
			}
			if (node instanceof Grid)
				return new engine.GridLayout(node, node.resolveTracks(defaults));
			if (node instanceof PageBreak) return new engine.PageBreak(node);
			if (node instanceof Svg)
				return new engine.Svg(node.source, node.settings);
			if (node instanceof Image)
				return new engine.Image(node.source, node.settings);
			if (ancestors.includes(node))
				throw new LayoutFitError(
					'A node cannot contain itself.',
					'invalid-nesting',
				);
			if (node instanceof Column || node instanceof Row) {
				const container =
					node instanceof Page
						? new engine.Page(node.settings)
						: node instanceof Row
							? new engine.Row(node.settings)
							: new engine.Column(node.settings);
				ancestors.push(node);
				for (const child of node.children) container.addNode(build(child));
				ancestors.pop();
				return container;
			}
			if (node instanceof CustomNode) {
				if (node.engine !== engine.Node)
					throw new Error('Custom layout belongs to another engine.');
				ancestors.push(node);
				const layout = node.create(build);
				ancestors.pop();
				return layout;
			}
			return new engine.Node(node.settings as NodeSettings);
		}
		return this.attach(build(root));
	}
	protected placeBody() {
		return this.#body.map((entry) => {
			if (entry instanceof Node) return this.place(entry);
			const { content, size } = entry;
			return {
				size,
				content:
					typeof content === 'function'
						? async () => this.place(await content())
						: this.place(content),
			};
		});
	}
	protected placeFooter() {
		const node = this.footer?.node;
		return typeof node === 'function'
			? (context: PageRenderContext) => this.place(node(context))
			: node && this.place(node);
	}
	protected get decorationEstimate() {
		let height = 0;
		if (this.header) {
			const { node, options } = this.header;
			height +=
				points(options.marginBottom ?? DEFAULT_DECORATION_MARGIN) +
				points(options.height ?? this.place(node).totalHeight);
		}
		if (this.footer) {
			const { node, options } = this.footer;
			height +=
				points(options.marginTop ?? DEFAULT_DECORATION_MARGIN) +
				points(
					options.height ??
						this.place(
							typeof node === 'function'
								? node({ pageNumber: 1, totalPages: 1 })
								: node,
						).totalHeight,
				);
		}
		return height;
	}

	protected abstract measureBox(
		layout: N,
	): Promise<{ width: number; height: number }>;

	/** Measure one placement before pagination. Width is the available parent width. */
	async measure(node: Node, { width }: { width?: Length } = {}) {
		const layout = this.place(node);
		if (width !== undefined) {
			const parent = new this.#backend.Column({ width });
			this.attach(parent);
			parent.addNode(layout);
		}
		await layout.prepareForRender();
		const box = await this.measureBox(layout);
		return {
			...box,
			totalHeight:
				box.height +
				Math.max(fixedMargin(layout.settings.marginTop), layout.flowMarginTop) +
				layout.flowMarginBottom,
			lines: layout instanceof this.#backend.Text ? layout.lines : undefined,
		};
	}
}
