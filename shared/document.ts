import type { parseDeltaBlocks } from './delta.ts';
import { DownloadTracker } from './download.ts';
import {
	inspectLayout,
	LayoutFitError,
	type LayoutNode,
	type RenderDiagnostics,
} from './layout-diagnostics.ts';
import { type Length, points } from './length.ts';
import { fixedMargin } from './margins.ts';
import {
	Column,
	Grid,
	Image,
	Node,
	OrderedList,
	Page,
	PageBreak,
	RichTextFlow,
	Row,
	Svg,
	Text,
	UnorderedList,
} from './nodes.ts';
import {
	type PageDimensions,
	type PageOptions,
	pageDimensions,
} from './page-size.ts';
import {
	type PageRenderContext,
	pageMargins,
	type RendererOptions,
} from './renderer.ts';
import { validateListOptions } from './rich-text.ts';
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

export class FooterHeights {
	#heights = new Map<string, number>();
	needsLayout = false;
	canSample = true;

	sample(key: string, height: number) {
		this.#heights.set(key, height);
	}

	// A sample can be taller than every real footer. If it blocks pagination,
	// count pages once without it. Never discard an actual measurement.
	discardSample(errors: RenderDiagnostics['errors']) {
		if (!this.canSample || !this.#heights.size) return false;
		if (
			errors.some(
				({ code }) =>
					code !== 'vertical-overflow' && code !== 'invalid-geometry',
			)
		)
			return false;
		this.#heights.clear();
		this.canSample = false;
		return true;
	}

	get(key: string) {
		return this.#heights.get(key) ?? 0;
	}

	reserve(key: string, height: number, laidOutHeight?: number) {
		this.canSample = false;
		const maximum = Math.max(this.get(key), height);
		this.#heights.set(key, maximum);
		if (laidOutHeight !== undefined && maximum > laidOutHeight + 0.01)
			this.needsLayout = true;
		return maximum;
	}
}

export interface MeasureOptions {
	/** Available parent width. Defaults to the active content width. */
	width?: Length;
}

export interface Measurement {
	width: number;
	height: number;
	totalHeight: number;
}

interface Layout {
	readonly flowMarginTop: number;
	readonly flowMarginBottom: number;
	readonly settings: {
		marginTop?: number | 'auto';
	};
	measurementWidth?: number;
	readonly totalHeight: number;
	prepareForRender(): Promise<void>;
}

type Backend<N extends Layout> = {
	onCustomNode?: () => void;
	Node: new (settings: NodeSettings) => N;
	Text: new (text: string, settings: Text['settings']) => N;
	Column: new (settings: Column['settings']) => N & { addNode(child: N): void };
	Row: new (settings: Row['settings']) => N & { addNode(child: N): void };
	Page: new (settings: Page['settings']) => N & { addNode(child: N): void };
	PageBreak: new (settings: PageBreak['settings']) => N;
	Image: new (source: string, settings: Image['settings']) => N;
	Svg: new (source: string, settings: Svg['settings']) => N;
	RichTextFlow: new (
		blocks: ReturnType<typeof parseDeltaBlocks>,
		settings: RichTextFlow['settings'],
	) => N;
	GridLayout: new (grid: Grid, tracks: GridTracks, children: N[]) => N;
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

export abstract class Document<N extends Layout & LayoutNode<N>> {
	readonly lineHeight: number;
	abstract readonly gridCell?: CellDefaults['gridCell'];
	abstract readonly tableCell?: CellDefaults['tableCell'];
	readonly #backend: Backend<N>;
	readonly #body: (Node | { content: PageContent; size: PageDimensions })[] =
		[];
	protected readonly pageSize: PageDimensions;
	protected activePageSize: PageDimensions;
	protected readonly margins: ReturnType<typeof pageMargins>;
	protected readonly downloads: DownloadTracker;
	get pageWidth() {
		return this.activePageSize[0];
	}
	get pageHeight() {
		return this.activePageSize[1];
	}
	get contentWidth() {
		return this.#contentWidth(this.pageWidth);
	}
	#contentWidth(pageWidth: number) {
		return pageWidth - this.margins.marginLeft - this.margins.marginRight;
	}
	get totalPageMargins() {
		return (
			this.margins.marginTop +
			this.margins.marginBottom +
			this.#decorationEstimate
		);
	}
	get contentHeight() {
		return this.pageHeight - this.totalPageMargins;
	}
	/** @internal */
	abstract hasFontFamily(name: string): boolean;
	protected header?: { node: Node; options: HeaderOptions };
	protected footer?: { node: Footer; options: FooterOptions };
	protected end?: { node: Node; background?: EndOfDocumentBackground };

	protected constructor(backend: Backend<N>, options: RendererOptions) {
		validateListOptions(options);
		this.downloads = new DownloadTracker(options.fetch);
		this.lineHeight = options.lineHeight ?? 1.2;
		if (!Number.isFinite(this.lineHeight) || this.lineHeight <= 0)
			throw new RangeError('lineHeight must be finite and positive.');
		this.#backend = backend;
		this.margins = pageMargins(options);
		this.pageSize = pageDimensions(options.size);
		this.activePageSize = this.pageSize;
	}
	add(...nodes: Node[]): this {
		for (const node of nodes) {
			if (node instanceof Page) this.addPage(node);
			else this.#body.push(node);
		}
		return this;
	}
	addPage(content: PageContent, { size }: PageOptions = {}): this {
		if (content instanceof Page) size ??= content.settings.size;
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
			if (node instanceof OrderedList || node instanceof UnorderedList) {
				// The box already applies explicit padding. Suppress the renderer's marker inset.
				const { paddingLeft, padding } = node.settings;
				if (paddingLeft !== undefined || padding !== undefined) {
					const key =
						node instanceof OrderedList ? 'orderedList' : 'unorderedList';
					return new engine.RichTextFlow(node.blocks, {
						...node.settings,
						[key]: { paddingLeft: 0 },
					});
				}
			}
			if (node instanceof RichTextFlow) {
				validateListOptions(node.settings);
				return new engine.RichTextFlow(node.blocks, node.settings);
			}
			if (node instanceof PageBreak) return new engine.PageBreak(node.settings);
			if (node instanceof Svg)
				return new engine.Svg(node.source, node.settings);
			if (node instanceof Image)
				return new engine.Image(node.source, node.settings);
			if (ancestors.includes(node))
				throw new LayoutFitError(
					'A node cannot contain itself.',
					'invalid-nesting',
				);
			if (node instanceof Grid) {
				const tracks = node.resolveTracks(defaults);
				ancestors.push(node);
				const children = tracks.children.map((child) => {
					// Each cell is an indivisible containing block with its own inner width.
					const cell = new engine.Column({ breakInside: 'avoid' });
					cell.addNode(build(child));
					return cell;
				});
				ancestors.pop();
				return new engine.GridLayout(node, tracks, children);
			}
			if (
				node instanceof Column ||
				node instanceof Row ||
				node instanceof Page
			) {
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
				engine.onCustomNode?.();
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
			if (typeof content !== 'function')
				return { size, content: this.place(content) };
			const create = async () => {
				const node = await content();
				if (node instanceof Page && node.settings.size !== undefined) {
					const [width, height] = pageDimensions(node.settings.size);
					if (width !== size[0] || height !== size[1])
						throw new Error(
							'Set the page size on addPage() before the factory runs.',
						);
				}
				return this.place(node);
			};
			return { size, content: create };
		});
	}
	protected async renderWithFooters<T>(
		diagnostics: RenderDiagnostics,
		render: (heights: FooterHeights) => Promise<T>,
	): Promise<T> {
		const heights = new FooterHeights();
		const warnings = diagnostics.warnings.length;
		// Rebuild placements: splitting can consume nodes, and page counts can change.
		for (let pass = 0; pass < 10; pass++) {
			this.activePageSize = this.pageSize;
			diagnostics.warnings.length = warnings;
			heights.needsLayout = false;
			const result = await render(heights);
			if (diagnostics.errors.length) {
				if (!heights.discardSample(diagnostics.errors)) return result;
				diagnostics.errors.length = 0;
			} else if (!heights.needsLayout) return result;
		}
		throw new LayoutFitError(
			'Footer heights did not stabilize after 10 passes.',
		);
	}

	protected placeFooter() {
		const node = this.footer?.node;
		return typeof node === 'function'
			? (context: PageRenderContext) => this.place(node(context))
			: node && this.place(node);
	}
	get #decorationEstimate() {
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

	/** Measure at the available parent width. Validates dimensions, fonts and nesting. Render to check final page fit. */
	async measure(
		node: Node,
		{ width }: MeasureOptions = {},
	): Promise<Measurement> {
		const layout = this.place(node);
		let available = width === undefined ? undefined : points(width);
		if (
			available !== undefined &&
			(!Number.isFinite(available) || available <= 0)
		)
			throw new RangeError('Measurement width must be finite and positive.');
		if (node instanceof Page && node.settings.size !== undefined) {
			const [pageWidth] = pageDimensions(node.settings.size);
			available = this.#contentWidth(pageWidth);
			if (available <= 0)
				throw new RangeError(
					'Page margins must leave a positive content width.',
				);
		}
		if (available !== undefined && !(node instanceof Page)) {
			const parent = new this.#backend.Column({
				width: available,
				maxWidth: available,
			});
			this.attach(parent);
			parent.addNode(layout);
		}
		const diagnostics: RenderDiagnostics = { errors: [], warnings: [] };
		const entries = inspectLayout<N>(
			layout,
			'measure',
			!(node instanceof Page),
			this.#backend,
			diagnostics,
			this,
			node instanceof Page,
		);
		if (diagnostics.errors.length)
			throw new Error(diagnostics.errors[0].message);
		if (available !== undefined) {
			// Keep the width local to this placement for concurrent measurements.
			if (node instanceof Page) layout.settings.width ??= available;
			for (const entry of entries) entry.node.measurementWidth = available;
		}
		await layout.prepareForRender();
		const box = await this.measureBox(layout);
		return {
			...box,
			totalHeight:
				box.height +
				Math.max(fixedMargin(layout.settings.marginTop), layout.flowMarginTop) +
				layout.flowMarginBottom,
		};
	}
}
