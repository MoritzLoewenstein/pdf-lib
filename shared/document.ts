import {
	type ContentsEntry,
	DocumentLinks,
	type HeadingTarget,
	type LinkContext,
	type LinkFactory,
	pageLabel,
	TableOfContents,
} from './contents.ts';
import { deltaHeadingLevel, type parseDeltaBlocks } from './delta.ts';
import { DownloadTracker } from './download.ts';
import { resolveTextBox } from './headings.ts';
import {
	inspectLayout,
	LayoutFitError,
	type LayoutNode,
	type RelayoutReason,
	type RenderDiagnostics,
	type RenderMetrics,
} from './layout-diagnostics.ts';
import { type Length, points } from './length.ts';
import { fixedMargin } from './margins.ts';
import {
	Column,
	Delta,
	Grid,
	Image,
	Node,
	OrderedList,
	Page,
	PageBreak,
	Paragraph,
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
	formatPage,
	type Reference,
	type ReferencePart,
	type TextContent,
} from './reference.ts';
import {
	type PageRenderContext,
	pageMargins,
	type RendererOptions,
} from './renderer.ts';
import {
	paragraphMargins,
	resolveLineHeight,
	validateListOptions,
} from './rich-text.ts';
import type { CellDefaults, GridTracks } from './table.ts';
import type { FooterOptions, HeaderOptions, NodeSettings } from './types.ts';
import { DEFAULT_DECORATION_MARGIN } from './types.ts';

type PageContent = Node | (() => Node | Promise<Node>);
type Decoration = Node | ((context: PageRenderContext) => Node);
type DecorationLayout = {
	page?: PageRenderContext;
	native?: boolean;
	needsPage?: boolean;
};

export class DecorationHeights {
	#heights = new Map<string, number>();
	#estimates = new Map<string, number>();
	readonly reasons = new Map<string, RelayoutReason>();
	readonly decoration: 'header' | 'footer';
	canSample = true;

	constructor(decoration: 'header' | 'footer') {
		this.decoration = decoration;
	}

	get needsLayout() {
		return this.reasons.size > 0;
	}

	beginPass() {
		this.reasons.clear();
		this.#estimates.clear();
	}

	sample(key: string, height: number) {
		this.#heights.set(key, height);
	}

	// Contents discovery runs explicit page factories before normal layout.
	forPageFactory(key: string, estimate: () => number) {
		const height = this.#heights.get(key) ?? estimate();
		this.#estimates.set(key, height);
		return height;
	}

	// A sample can be taller than every real decoration. If it blocks pagination,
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

	reserve(
		key: string,
		pageNumber: number,
		height: number,
		laidOutHeight?: number,
	) {
		// The first real measurement supersedes all provisional samples.
		if (this.canSample) this.#heights.clear();
		this.canSample = false;
		const previous = this.get(key);
		const maximum = Math.max(previous, height);
		this.#heights.set(key, maximum);
		// A page factory can have read a different estimate before layout began.
		const estimate = this.#estimates.get(key);
		if (estimate !== undefined && Math.abs(maximum - estimate) > 0.01)
			laidOutHeight = estimate;
		if (
			laidOutHeight === undefined ||
			Math.abs(maximum - laidOutHeight) <= 0.01
		)
			this.reasons.delete(key);
		else if (height > previous || !this.reasons.has(key))
			this.reasons.set(key, {
				type: `${this.decoration}-height`,
				pageNumber,
				previousHeight: laidOutHeight,
				requiredHeight: maximum,
			});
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
		id?: string | null;
		marginTop?: number | 'auto';
	};
	measurementWidth?: number;
	/** @internal */
	measurementOnly: boolean;
	readonly totalHeight: number;
	prepareForRender(): Promise<void>;
}

type Backend<N extends Layout> = {
	sourceOnly?: boolean;
	deferPage?: (id: string, resolve: (page: PageRenderContext) => void) => void;
	onCustomNode?: () => void;
	Node: new (settings: NodeSettings) => N;
	Text: new (text: string, settings: Text['settings']) => N;
	Column: new (
		settings: Column['settings'],
	) => N & { addNode(child: N, native?: boolean): void };
	Row: new (settings: Row['settings']) => N & { addNode(child: N): void };
	Page: new (
		settings: Page['settings'],
	) => N & { addNode(child: N, native?: boolean): void };
	PageBreak: new (settings: PageBreak['settings']) => N;
	Image: new (source: string, settings: Image['settings']) => N;
	Svg: new (source: string, settings: Svg['settings']) => N;
	RichTextFlow: new (
		blocks: ReturnType<typeof parseDeltaBlocks>,
		settings: RichTextFlow['settings'],
	) => N;
	GridLayout: new (
		grid: Grid,
		tracks: GridTracks,
		children: N[],
		contents: boolean,
	) => N;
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
	protected get nativeNodes() {
		return false;
	}
	readonly lineHeight: number;
	readonly textBoxTrim: RendererOptions['textBoxTrim'];
	readonly textBoxEdge: RendererOptions['textBoxEdge'];
	readonly #paragraph: ReturnType<typeof paragraphMargins>;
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
	protected header?: { node: Decoration; options: HeaderOptions };
	protected footer?: { node: Decoration; options: FooterOptions };
	protected end?: Node;

	protected constructor(backend: Backend<N>, options: RendererOptions) {
		validateListOptions(options);
		this.#paragraph = paragraphMargins(options.paragraph);
		this.downloads = new DownloadTracker(options.fetch);
		this.lineHeight = resolveLineHeight(options.lineHeight);
		({ textBoxTrim: this.textBoxTrim, textBoxEdge: this.textBoxEdge } =
			resolveTextBox(options));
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
		const dimensions =
			size === undefined ? this.pageSize : pageDimensions(size);
		if (this.nativeNodes && typeof content === 'function')
			throw new TypeError(
				'Direct requires a page node instead of a page factory.',
			);
		this.#body.push({ content, size: dimensions });
		return this;
	}
	setHeader(node: Decoration, options: HeaderOptions = {}): this {
		if (this.nativeNodes && typeof node === 'function')
			throw new TypeError(
				'Use Ref.page() and Ref.pages() instead of a header factory in Direct.',
			);
		this.header = { node, options };
		return this;
	}
	setFooter(node: Decoration, options: FooterOptions = {}): this {
		if (this.nativeNodes && typeof node === 'function')
			throw new TypeError(
				'Use Ref.page() and Ref.pages() instead of a footer factory in Direct.',
			);
		this.footer = { node, options };
		return this;
	}
	setEndOfDocument(node: Node): this {
		this.end = node;
		return this;
	}

	protected abstract attach(layout: N): N;
	readonly #titles = new Map<string, string>();
	readonly #titleParts = new Map<`#${string}`, ReferencePart>();
	#destinations?: Map<string, LinkContext>;
	/** @internal */
	readonly changedLinks = new Set<`#${string}`>();
	/** @internal */
	linkText(
		factory: LinkFactory,
		id: string,
		pageNumber: number,
		totalPages: number,
	) {
		const context: LinkContext = {
			href: `#${id}`,
			title: this.#titles.get(id),
			pageNumber,
			totalPages,
		};
		this.#destinations?.set(id, context);
		return this.#label(factory, context);
	}
	#label(factory: LinkFactory, context: LinkContext) {
		const label = factory(context);
		if (/[\r\n]/.test(label))
			throw new LayoutFitError(
				'Link factories must return a single line.',
				'vertical-overflow',
			);
		return label;
	}
	protected place(
		root: Node,
		links?: DocumentLinks,
		bodyHeadings?: HeadingTarget[],
		decoration?: DecorationLayout,
	): N {
		const engine = this.#backend;
		const defaults = this;
		const ancestors: Node[] = [];
		let contentsGrid: Grid | undefined;
		function fieldContext(canUseNative: boolean) {
			if (!decoration)
				throw new LayoutFitError(
					'Page fields require a header or footer.',
					'invalid-nesting',
				);
			if (decoration.page) return decoration.page;
			if (decoration.native && canUseNative) return;
			decoration.needsPage = true;
			return { pageNumber: 1, totalPages: 1 };
		}
		function resolve(part: string | Reference, native: boolean): ReferencePart {
			if (typeof part === 'string') return { text: part };
			const first = { pageNumber: 1, totalPages: 1 };
			if (part.field === 'title') {
				const { href } = part;
				let value = defaults.#titleParts.get(href);
				if (!value) {
					const id = href.slice(1);
					const title =
						defaults.#titles.get(id) ?? defaults.#destinations?.get(id)?.title;
					value = { text: title ?? ' ' };
					defaults.#titleParts.set(href, value);
				}
				// Share the forward title, but keep the link local to this occurrence.
				return part.role === 'link'
					? {
							get text() {
								return value.text;
							},
							href,
						}
					: value;
			}
			if (part.field === 'pageNumber' && part.href) {
				const target = part.href;
				const href = part.role === 'link' ? target : undefined;
				const id = target.slice(1);
				const text = formatPage(part, defaults.#destinations?.get(id) ?? first);
				if (!engine.deferPage) return { text, href, pageField: part };
				engine.deferPage(id, ({ pageNumber, totalPages }) => {
					const actual = defaults.linkText(
						(page) => formatPage(part, page),
						id,
						pageNumber,
						totalPages,
					);
					if (text !== actual) defaults.changedLinks.add(target);
				});
				return { text, href };
			}
			const page = fieldContext(native);
			return {
				text: formatPage(part, page ?? first),
				pageField: page ? undefined : part,
			};
		}
		function build(node: Node): N {
			const headings = contentsGrid ? undefined : bodyHeadings;
			if ('id' in node.settings && node.settings.id != null) {
				if (decoration)
					throw new LayoutFitError(
						'Repeating headers and footers cannot contain destination IDs.',
						'invalid-reference',
					);
				links?.reserve(node.settings.id);
			}
			if (node instanceof TableOfContents) {
				if (ancestors.some((parent) => parent instanceof Grid))
					throw new LayoutFitError(
						'TableOfContents cannot be nested in a grid cell.',
						'invalid-nesting',
					);
				const column = new engine.Column({ id: node.settings.id });
				const fill = (entries: readonly ContentsEntry[]) => {
					const grid = node.content(entries, defaults.nativeNodes);
					if (!grid) return;
					// Headings in a contents layout are not document sections.
					contentsGrid = grid;
					const layout = build(grid);
					contentsGrid = undefined;
					return () => column.addNode(layout);
				};
				if (node.entries) fill(node.entries)?.();
				else if (links && headings) links.contents.push(fill);
				else
					throw new LayoutFitError(
						'An automatic TableOfContents requires document flow.',
						'invalid-nesting',
					);
				return column;
			}
			if (node instanceof Text) {
				const { linkFactory, href, width } = node.settings;
				if (
					(engine.sourceOnly || defaults.nativeNodes) &&
					linkFactory &&
					linkFactory !== pageLabel
				)
					throw new TypeError('Use Ref.pageLink instead of a Link factory.');
				const input: TextContent = node.text;
				const content =
					typeof input === 'object' && 'field' in input ? [input] : input;
				if (
					typeof content !== 'string' &&
					content.some((part) => typeof part !== 'string')
				) {
					const wrapReferences = content.some(
						(part) => typeof part !== 'string' && part.field === 'title',
					);
					const inline =
						node.settings.writingMode !== 'sideways-lr' &&
						(wrapReferences ||
							!content.some(
								(part) => typeof part === 'string' && /[\r\n]/.test(part),
							));
					const intrinsic =
						ancestors.length &&
						(width === undefined || width === 'fit-content');
					// A standalone number in a fixed box can be painted after pagination
					// like a Link factory, without repeating the whole jsPDF layout.
					const only = content[0];
					if (
						engine.deferPage &&
						inline &&
						!href &&
						width !== undefined &&
						width !== 'fit-content' &&
						content.length === 1 &&
						typeof only !== 'string' &&
						only.field === 'pageNumber' &&
						only.href
					)
						return new engine.Text('0', {
							...node.settings,
							href: only.role === 'link' ? only.href : undefined,
							linkTarget: only.href,
							linkFactory: (page) => formatPage(only, page),
						});
					const parts = content.map((part) =>
						resolve(
							part,
							inline &&
								(!intrinsic || !!engine.sourceOnly || defaults.nativeNodes),
						),
					);
					if (
						(!inline &&
							content.some(
								(part) =>
									typeof part !== 'string' && 'href' in part && part.href,
							)) ||
						(href && parts.some((part) => part.href))
					)
						throw new LayoutFitError(
							'Inline references require horizontal text without an enclosing link. Only title labels can wrap.',
							'invalid-nesting',
						);
					if (!inline)
						return new engine.Text(
							parts.map((part) => part.text).join(''),
							node.settings,
						);
					return new engine.Text('', {
						...node.settings,
						pageParts: parts,
						wrapReferences,
					});
				}
				if (
					linkFactory &&
					href &&
					(width === undefined || width === 'fit-content')
				) {
					const id = href.slice(1);
					const context = defaults.#destinations?.get(id) ?? {
						href: `#${id}` as const,
						title: defaults.#titles.get(id),
						pageNumber: 1,
						totalPages: 1,
					};
					const linkSample = defaults.#label(linkFactory, context);
					// Keep a line for forward links whose title isn't available yet.
					return new engine.Text(linkSample || ' ', {
						...node.settings,
						linkSample,
					});
				}
				const text = typeof content === 'string' ? content : content.join('');
				const layout = new engine.Text(text, node.settings);
				const level = node.settings.headingLevel;
				const { id } = node.settings;
				if (level && id !== null && text.trim()) {
					const title = text.trim();
					if (links && id) defaults.#titles.set(id, title);
					headings?.push({
						title,
						level,
						target: layout.settings,
					});
				}
				return layout;
			}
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
				const settings = { ...node.settings };
				if (node instanceof Paragraph) {
					settings.marginTop ??= defaults.#paragraph.marginTop;
					settings.marginBottom ??= defaults.#paragraph.marginBottom;
				} else if (node instanceof Delta) {
					settings.paragraph = paragraphMargins(
						settings.paragraph,
						defaults.#paragraph,
					);
				}
				const paragraph = node.blocks[0];
				if (paragraph?.type === 'line' && paragraph.pageLabel) {
					const segments = paragraph.segments.map((run) => {
						if (!run.pageField) return run;
						const part = resolve(run.pageField, true);
						const { href, pageField } = part;
						return {
							get text() {
								return part.text;
							},
							pageField,
							attributes: href
								? { ...run.attributes, link: href }
								: run.attributes,
						};
					});
					const pageLabel = !paragraph.segments.some(
						(run) => run.pageField?.field === 'title',
					);
					return new engine.RichTextFlow(
						[{ ...paragraph, segments, pageLabel }],
						settings,
					);
				}
				if (node instanceof Delta && headings) {
					const blocks = node.blocks.map((block) => {
						if (block.type !== 'line' || block.attributes.list) return block;
						const level = deltaHeadingLevel(
							block.attributes.header,
							node.settings.headingStartLevel,
						);
						if (!level) return block;
						const title = block.segments
							.map((run) => run.text)
							.join('')
							.trim();
						const target = { ...block };
						if (title) headings.push({ title, level, target });
						return target;
					});
					return new engine.RichTextFlow(blocks, settings);
				}
				return new engine.RichTextFlow(node.blocks, settings);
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
				return new engine.GridLayout(
					node,
					tracks,
					children,
					node === contentsGrid,
				);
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
				for (const child of node.children)
					container.addNode(build(child), defaults.nativeNodes);
				ancestors.pop();
				return container;
			}
			if (node instanceof CustomNode) {
				if (defaults.nativeNodes)
					throw new TypeError(
						'Custom nodes require the Typst source renderer.',
					);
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
	#earlyPage?: { header: DecorationHeights; footer: DecorationHeights };
	protected async placeBody(
		header: DecorationHeights,
		footer: DecorationHeights,
	) {
		const links = new DocumentLinks();
		const groups: HeadingTarget[][] = [];
		const entries = this.#body.map((entry) => {
			const headings: HeadingTarget[] = [];
			groups.push(headings);
			if (entry instanceof Node) return this.place(entry, links, headings);
			const { content, size } = entry;
			if (typeof content !== 'function')
				return { size, content: this.place(content, links, headings) };
			const create = async () => {
				const node = await content();
				if (node instanceof Page && node.settings.size !== undefined) {
					const [width, height] = pageDimensions(node.settings.size);
					if (width !== size[0] || height !== size[1])
						throw new Error(
							'Set the page size on addPage() before the factory runs.',
						);
				}
				return this.place(
					node,
					links,
					links.contents.length ? headings : undefined,
				);
			};
			return { size, content: create };
		});
		const closing = this.end && this.place(this.end, links);
		// Resolve forward titles before either engine measures the placed nodes.
		const missingTitle = [...this.#titleParts.keys()].some(
			(href) => !this.#titles.has(href.slice(1)),
		);
		if (links.contents.length || missingTitle) {
			for (const entry of entries) {
				if ('size' in entry && typeof entry.content === 'function') {
					this.activePageSize = entry.size;
					this.#earlyPage = { header, footer };
					try {
						entry.content = await entry.content();
					} finally {
						this.#earlyPage = undefined;
					}
				}
			}
			this.activePageSize = this.pageSize;
			if (links.contents.length) links.populate(groups.flat(), this.#titles);
		}
		for (const [href, part] of this.#titleParts) {
			const title = this.#titles.get(href.slice(1));
			if (title) part.text = title;
		}
		return { entries, closing };
	}
	protected validateNativeTitles() {
		for (const href of this.#titleParts.keys()) {
			if (!this.#titles.has(href.slice(1)))
				throw new LayoutFitError(
					`No heading title for ${href}.`,
					'invalid-reference',
				);
		}
	}
	protected async renderWithDecorations<T>(
		diagnostics: RenderDiagnostics,
		metrics: Pick<RenderMetrics, 'renderPasses' | 'passes'>,
		render: (
			header: DecorationHeights,
			footer: DecorationHeights,
		) => Promise<T>,
	): Promise<T> {
		const header = new DecorationHeights('header');
		const footer = new DecorationHeights('footer');
		if (this.nativeNodes) {
			const start = performance.now();
			metrics.renderPasses++;
			try {
				return await render(header, footer);
			} finally {
				this.#titleParts.clear();
				this.#titles.clear();
				metrics.passes.push({
					durationMs: performance.now() - start,
					reasons: [],
				});
			}
		}
		const destinations = new Map<string, LinkContext>();
		const warnings = diagnostics.warnings.length;
		// Rebuild placements: splitting can consume nodes, and page counts can change.
		while (metrics.renderPasses < 10) {
			metrics.renderPasses++;
			this.activePageSize = this.pageSize;
			diagnostics.warnings.length = warnings;
			header.beginPass();
			footer.beginPass();
			this.changedLinks.clear();
			this.#titleParts.clear();
			this.#destinations = destinations;
			const reasons: RelayoutReason[] = [];
			const start = performance.now();
			let result: T;
			try {
				result = await render(header, footer);
				// A lazy page or decoration can introduce a reference after placeBody.
				for (const [href, part] of this.#titleParts) {
					const id = href.slice(1);
					const title = this.#titles.get(id);
					if (!title)
						throw new LayoutFitError(
							`No heading title for ${href}.`,
							'invalid-reference',
						);
					if (title !== part.text) {
						this.changedLinks.add(href);
						destinations.set(id, {
							href,
							pageNumber: 1,
							totalPages: 1,
							...destinations.get(id),
							title,
						});
					}
				}
			} finally {
				this.#destinations = undefined;
				this.#titleParts.clear();
				this.#titles.clear();
				metrics.passes.push({ durationMs: performance.now() - start, reasons });
			}
			if (diagnostics.errors.length) {
				for (const heights of [header, footer]) {
					if (heights.discardSample(diagnostics.errors))
						reasons.push({
							type: 'decoration-sample',
							decoration: heights.decoration,
						});
				}
				if (!reasons.length) return result;
				diagnostics.errors.length = 0;
			} else {
				reasons.push(...header.reasons.values(), ...footer.reasons.values());
				for (const href of this.changedLinks)
					reasons.push({ type: 'link-label', href });
				if (!reasons.length) return result;
			}
		}
		throw new LayoutFitError(
			'Document layout did not stabilize after 10 passes.',
		);
	}

	protected placeDecoration(node: Decoration, native = false) {
		const perPage = (page: PageRenderContext) =>
			this.place(
				typeof node === 'function' ? node(page) : node,
				undefined,
				undefined,
				{ page },
			);
		if (typeof node === 'function') return perPage;
		const decoration: DecorationLayout = { native };
		const layout = this.place(node, undefined, undefined, decoration);
		return decoration.needsPage ? perPage : layout;
	}
	get #decorationEstimate() {
		const estimate = (node: Decoration, slot: 'header' | 'footer') => {
			const page = { pageNumber: 1, totalPages: 1 };
			const sample = () =>
				this.place(
					typeof node === 'function' ? node(page) : node,
					undefined,
					undefined,
					{ page },
				).totalHeight;
			if (typeof node !== 'function') return sample();
			return this.#earlyPage
				? this.#earlyPage[slot].forPageFactory(
						this.activePageSize.join(','),
						sample,
					)
				: sample();
		};
		let height = 0;
		if (this.header) {
			const { node, options } = this.header;
			height +=
				points(options.marginBottom ?? DEFAULT_DECORATION_MARGIN) +
				points(options.height ?? estimate(node, 'header'));
		}
		if (this.footer) {
			const { node, options } = this.footer;
			height +=
				points(options.marginTop ?? DEFAULT_DECORATION_MARGIN) +
				points(options.height ?? estimate(node, 'footer'));
		}
		return height;
	}

	/** @internal */
	protected measurementContext(node: Node) {
		return {
			layout: this.place(node),
			backend: this.#backend,
			renderer: this as Document<N>,
			attach: (parent: N) => this.attach(parent),
			contentWidth: (width: number) => this.#contentWidth(width),
		};
	}
}

/** @internal Only PDF renderers import this operation. */
export async function measureNode<N extends Layout & LayoutNode<N>>(
	node: Node,
	{ width }: MeasureOptions,
	{
		layout,
		backend,
		renderer,
		attach,
		contentWidth,
	}: ReturnType<Document<N>['measurementContext']>,
	measureBox: (layout: N) => Promise<{ width: number; height: number }>,
): Promise<Measurement> {
	let available = width === undefined ? undefined : points(width);
	if (
		available !== undefined &&
		(!Number.isFinite(available) || available <= 0)
	)
		throw new RangeError('Measurement width must be finite and positive.');
	if (node instanceof Page && node.settings.size !== undefined) {
		const [pageWidth] = pageDimensions(node.settings.size);
		available = contentWidth(pageWidth);
		if (available <= 0)
			throw new RangeError('Page margins must leave a positive content width.');
	}
	if (available !== undefined && !(node instanceof Page)) {
		const parent = new backend.Column({
			width: available,
			maxWidth: available,
		});
		attach(parent);
		parent.addNode(layout);
	}
	const diagnostics: RenderDiagnostics = { errors: [], warnings: [] };
	const entries = inspectLayout<N>(
		layout,
		'measure',
		!(node instanceof Page),
		backend,
		diagnostics,
		renderer,
		node instanceof Page,
	);
	if (diagnostics.errors.length) throw new Error(diagnostics.errors[0].message);
	if (node instanceof Page) layout.settings.width ??= available;
	for (const entry of entries) {
		entry.node.measurementOnly = true;
		if (available !== undefined) entry.node.measurementWidth = available;
	}
	await layout.prepareForRender();
	const box = await measureBox(layout);
	if (node instanceof Page) return { ...box, totalHeight: box.height };
	return {
		...box,
		totalHeight:
			box.height +
			Math.max(fixedMargin(layout.settings.marginTop), layout.flowMarginTop) +
			layout.flowMarginBottom,
	};
}
