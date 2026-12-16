import {
	type LinkFactory,
	referenceOverflow,
	referenceVerticalOverflow,
} from '../shared/contents.ts';
import { type DecorationHeights, Document } from '../shared/document.ts';
import { cachedResource } from '../shared/download.ts';
import { bundledFontFamily } from '../shared/font-assets.ts';
import { FontFamilies } from '../shared/font-face.ts';
import { loadImageBytes, rasterInfo } from '../shared/image-source.ts';
import {
	asUint8Array,
	checkGeometry,
	checkHeight,
	checkPageBody,
	checkWidths,
	type Diagnostic,
	heightLimits,
	inspectLayout,
	type RenderDiagnostics,
	type RenderMetrics,
	type RenderResult,
	recordRenderFailure,
} from '../shared/layout-diagnostics.ts';
import {
	type Length,
	type PointSettings,
	pointSettings,
	points,
} from '../shared/length.ts';
import { alignment } from '../shared/node-settings.ts';
import type { PageDimensions } from '../shared/page-size.ts';
import { pageOverflow } from '../shared/reference.ts';
import type {
	PageRenderContext,
	RendererOptions as SharedRendererOptions,
} from '../shared/renderer.ts';
import { svgDimensions, svgSource } from '../shared/svg.ts';
import {
	type AutoLinkBehavior,
	DEFAULT_DECORATION_MARGIN,
	DEFAULT_FONT_SIZE,
	type EndOfDocumentBackground,
	type FontFaceOptions,
	type FooterOptions,
	type HeaderOptions,
} from '../shared/types.ts';
import type {
	BundledStyles,
	TypstDocumentOptions,
	TypstRendererOptions,
} from './compiler.ts';
import { createCompiler, getDefaultCompiler } from './compiler.ts';
import {
	bundledFontBoxEm,
	quoted,
	textOverflow,
	typstColor,
	typstImageAlt,
	typstLanguage,
	typstParagraphs,
} from './delta-to-typst.ts';
import {
	Column,
	flowGap,
	Image,
	Node,
	Page,
	PageBreak,
	RichTextFlow,
	Row,
	Svg,
	Text,
} from './nodes.ts';
import { cellMeasurement, GridLayout, shareable } from './table.ts';
import { LayoutTemplates } from './templates.ts';

export interface RendererOptions
	extends SharedRendererOptions,
		Pick<TypstRendererOptions, 'wasmUrl'> {
	/** Export PDF/UA-1 with Typst's accessibility checks. Requires title and language. */
	pdfStandard?: 'ua-1';
}
type Decoration = Node | ((context: PageRenderContext) => Node);
type Section = {
	size: PageDimensions;
	explicit: boolean;
	nodes: Node[];
	layout: ReturnType<typeof inspectLayout<Node>>;
	factory?: () => Node | Promise<Node>;
};
type LabelProbe = {
	width: number;
	node: Node;
	measuredHeight?: number;
};
type HeightProbe = LabelProbe & { source: string };
type HeightCheck = HeightProbe & { entry: Parameters<typeof checkHeight>[0] };
type LinkDestination = [index: number, pageNumber: number, totalPages: number];

// Share identical expressions within one query while retaining each placement's index.
function measurementBatch() {
	const expressions = new Map<string, number>();
	function measure(expression: string) {
		const index = expressions.get(expression);
		if (index !== undefined) return index;
		expressions.set(expression, expressions.size);
		return expressions.size - 1;
	}
	return { expressions, measure };
}

export class Renderer extends Document<Node> {
	/** @internal Nested and wrapped rows also emit markup during body probes. */
	measuringBody = false;
	private readonly options: RendererOptions;
	#header?: {
		node: Decoration;
		options: PointSettings<HeaderOptions, keyof HeaderOptions>;
	};
	#footer?: {
		node: Decoration;
		options: PointSettings<FooterOptions, keyof FooterOptions>;
	};
	#end?: { node: Node; background?: EndOfDocumentBackground };
	#assets = new Map<string, Promise<{ name: string; bytes: Uint8Array }>>();
	#assetId = 0;
	#fonts: Uint8Array[] = [];
	#bundledFamilyOverridden = false;
	#availableFamilies = new Set<string>();
	#families = new FontFamilies();
	#styles: BundledStyles = 'none';
	#compiler?: ReturnType<typeof createCompiler>;
	#pagination?: {
		source: string;
		compiler: ReturnType<typeof createCompiler>;
		assetId: number;
		keys: string[];
		destinations: LinkDestination[];
	};
	#metrics?: Required<RenderMetrics>;
	#placement?: string[];
	#pending?: Promise<RenderResult>;
	#links: { factory: LinkFactory; id: string; node: Text }[] = [];
	/** @internal */
	registerLink(factory: LinkFactory, id: string, node: Text) {
		return this.#links.push({ factory, id, node }) - 1;
	}
	#diagnostics: RenderDiagnostics = { errors: [], warnings: [] };
	#explicitPageMargins?: number;
	readonly fontSize: number;

	constructor(options: RendererOptions = {}) {
		super(
			{
				// Custom nodes may emit arbitrary Typst, including emphasis.
				onCustomNode: () => this.#requireStyle('both'),
				Node,
				Column,
				Row,
				Page,
				PageBreak,
				Text,
				Image,
				Svg,
				RichTextFlow,
				GridLayout,
			},
			options,
		);
		if ('fonts' in options)
			throw new TypeError(
				'Use await renderer.addFont(source) instead of Renderer({ fonts }).',
			);
		if (options.pdfStandard !== undefined && options.pdfStandard !== 'ua-1')
			throw new TypeError('Only pdfStandard "ua-1" is supported.');
		this.options = options;
		if (this.useBundledFonts)
			this.#availableFamilies.add(bundledFontFamily.toLowerCase());
		this.fontSize = points(options.fontSize ?? DEFAULT_FONT_SIZE);
	}

	get language() {
		return this.options.language;
	}
	/** @internal */
	get usesLatinDirection() {
		const { language } = this;
		return (
			!language ||
			(/^[a-z]{2,3}$/i.test(language) &&
				new Intl.Locale(language).maximize().script === 'Latn')
		);
	}
	get headings() {
		return this.options.headings;
	}
	get autoLinkBehavior(): AutoLinkBehavior {
		return this.options.autoLinkBehavior ?? 'linkUnstyled';
	}
	get orderedList() {
		return this.options.orderedList;
	}
	get unorderedList() {
		return this.options.unorderedList;
	}
	get gridCell() {
		return this.options.gridCell;
	}
	get tableCell() {
		return this.options.tableCell;
	}
	get #headerGap() {
		return this.#header
			? (this.#header.options.marginBottom ?? DEFAULT_DECORATION_MARGIN)
			: 0;
	}
	get #footerGap() {
		return this.#footer
			? (this.#footer.options.marginTop ?? DEFAULT_DECORATION_MARGIN)
			: 0;
	}
	/** Vertical page margins in points, measured inside an addPage callback. */
	get totalPageMargins() {
		return this.#explicitPageMargins ?? super.totalPageMargins;
	}

	/** @internal */
	length(value: Length) {
		return `${points(value)}pt`;
	}
	/** @internal */
	hasFontFamily(name: string) {
		return this.#availableFamilies.has(
			this.#families.embeddedName({}, name).toLowerCase(),
		);
	}
	/** @internal */
	get useBundledFonts() {
		return this.options.fontPreset !== 'none';
	}
	/** @internal */
	isBundledFont(family: string) {
		return (
			this.useBundledFonts &&
			!this.#bundledFamilyOverridden &&
			family.toLowerCase() === bundledFontFamily.toLowerCase()
		);
	}
	/** @internal */
	paragraphFont(name?: string) {
		// Leading measures the paragraph's base H, independently of styled runs.
		const fontFamily = this.fontFamily(name);
		return {
			fontFamily,
			useBundledFonts: this.useBundledFonts,
			bundledBase: this.isBundledFont(fontFamily),
		};
	}
	#requireStyle(style: Exclude<BundledStyles, 'none'>) {
		if (
			this.#styles === style ||
			this.#styles === 'both' ||
			!this.useBundledFonts
		)
			return;
		// Compiler font books are immutable. A later page or footer can introduce a new face.
		this.#styles = this.#styles === 'none' ? style : 'both';
		this.#compiler = undefined;
	}
	/** @internal */
	fontFamily(
		name?: string,
		face?: FontFaceOptions,
		warnings?: RenderDiagnostics['warnings'],
	) {
		// The paragraph base is also resolved for runs that never use the regular face.
		if (!this.useBundledFonts) {
			if (!face)
				return name
					? this.#families.embeddedName({}, name)
					: (this.#families.baseFamily() ?? '');
			return this.#families.embeddedName(
				face,
				this.#families.requireFamily(name, face, true),
			);
		}
		this.#requireStyle(face?.fontStyle ?? 'normal');
		const family = name ?? this.#families.defaultName(face ?? {}, warnings);
		return this.#families.embeddedName(face ?? {}, family);
	}

	/** Register a static or variable font using its metadata and an optional family alias. */
	async addFont(
		source: string | Uint8Array,
		options: { fontFamily?: string } = {},
	): Promise<void> {
		const face = await this.#families.load(source, options, this.downloads);
		this.#families.add(face);
		if (this.#fonts.includes(face.bytes)) return;
		this.#bundledFamilyOverridden ||=
			face.typstFamily.toLowerCase() === bundledFontFamily.toLowerCase();
		this.#availableFamilies.add(face.typstFamily.toLowerCase());
		this.#fonts.push(face.bytes);
		this.#compiler = undefined;
	}

	protected attach(layout: Node) {
		return layout.attach(this);
	}

	get #textDefaults() {
		const font =
			this.useBundledFonts && this.#styles !== 'none'
				? bundledFontFamily
				: this.#families.baseFamily();
		const text = (
			name: string,
			bundled: boolean,
		) => `#let ${name}(family, size, fill, weight, style, justified, body, factor: ${this.lineHeight}) = [#set text(font: family, size: size, fill: fill, weight: weight, style: style)
${typstParagraphs('#body', 'justified', 'factor', bundled ? 'size' : undefined)}]\n`;
		return `#set text(${font ? `font: ${quoted(font)}, ` : ''}top-edge: "ascender", bottom-edge: "descender"${this.language ? `, ${typstLanguage(this.language)}` : ''})
#set block(spacing: 0pt)
#let pdf-lib-final = false
#let pdf-lib-labels = ()
${this.useBundledFonts ? text('pdf-lib-text', true) : ''}${this.#fonts.length || !this.useBundledFonts ? text('pdf-lib-custom-text', false) : ''}`;
	}

	#widthBatch?: { items: Node[]; ready: Promise<void> };

	/** @internal Independent rows share one query. Nested rows join the next batch once their parent has a width. */
	fitRowItems(items: Node[]) {
		if (!this.#widthBatch) {
			const batch: Node[] = [];
			const ready = Promise.resolve().then(() => {
				this.#widthBatch = undefined;
				return this.#measureWidths(batch);
			});
			this.#widthBatch = { items: batch, ready };
		}
		this.#widthBatch.items.push(...items);
		return this.#widthBatch.ready;
	}

	async #measureLabels(
		...[items, mode]: [Node[], 'width' | 'fontBox'] | [LabelProbe[], 'height']
	) {
		if (!this.useBundledFonts || this.language)
			return mode === 'height' ? [] : items;
		const remaining: Node[] = [];
		const groups = new Map<
			string,
			{ node: Text; label: string; probe?: LabelProbe }[]
		>();
		for (const item of items) {
			const node = item instanceof Node ? item : item.node;
			if (
				mode === 'fontBox' &&
				node instanceof Text &&
				node.fontBox !== undefined
			)
				continue;
			const label =
				node instanceof Text &&
				(mode === 'fontBox' && !(node.parent instanceof Row)
					? node.plainParagraph
					: node.plainLabel);
			if (!label) {
				remaining.push(node);
				continue;
			}
			const { fontSize, fontWeight, fontStyle } = node.settings;
			if (mode === 'fontBox') {
				node.fontBox = (fontSize ?? this.fontSize) * bundledFontBoxEm;
				if (
					!(node.parent instanceof Row) ||
					node.settings.width !== 'fit-content'
				)
					continue;
			}
			const probe = item instanceof Node ? undefined : item;
			let key = `${fontSize}:${fontWeight}:${fontStyle}`;
			if (probe) key += `:${probe.width}:${node.settings.lineHeight}`;
			const group = groups.get(key) ?? [];
			group.push({ node, label, probe });
			groups.set(key, group);
		}
		if (groups.size) {
			const { measureLabels } = await this.#loadCompiler();
			for (const group of groups.values()) {
				const {
					fontSize = this.fontSize,
					fontWeight,
					fontStyle,
					lineHeight = this.lineHeight,
				} = group[0].node.settings;
				const sizes = measureLabels(
					new Set(group.map((item) => item.label)),
					fontSize,
					fontWeight === 'bold',
					fontStyle === 'italic',
					group[0].probe?.width,
					Math.max(0, fontSize * (lineHeight - bundledFontBoxEm)),
				);
				for (const { node, label, probe } of group) {
					const size = sizes.get(label);
					if (!size) remaining.push(node);
					else if (mode === 'width') node.fitLabel(size);
					else if (probe) probe.measuredHeight = size.height;
					else if (node.parent instanceof Row) {
						node.fittedWidth = Math.min(
							node.maxWidth,
							node.parent.innerWidth,
							size.width,
						);
						if (node.fittedWidth === size.width) node.intrinsicSize = size;
					}
				}
			}
		}
		return remaining;
	}

	async #measureWidths(items: Node[]) {
		items = await this.#measureLabels(items, 'width');
		if (!items.length) return;
		const { expressions, measure } = measurementBatch();
		const indices = await Promise.all(
			items.map(async (node) => {
				const probe = node instanceof Text ? node.widthProbe() : undefined;
				return measure(
					probe ??
						`measure([${await node.toTypst(false, false, undefined, 0, 0)}]).width / 1pt`,
				);
			}),
		);
		// A capped label may wrap. Only return a height when it fits naturally.
		const [sizes] = await this.#query<(number | [number, number])[]>(
			`${this.#textDefaults}#let pdf-lib-fit(cap, body) = {
	let size = measure(body)
	if size.width > cap { cap / 1pt } else { (size.width / 1pt, size.height / 1pt) }
}
#context [#metadata((${[...expressions.keys()].join(',')},)) <pdf-lib-widths>]`,
			{ files: await this.#files() },
			'<pdf-lib-widths>',
		);
		for (const [i, node] of items.entries()) {
			const size = sizes[indices[i]];
			node.settings.width = typeof size === 'number' ? size : size[0];
			if (node instanceof Text)
				node.intrinsicSize =
					typeof size === 'number'
						? undefined
						: { width: size[0], height: size[1] };
		}
	}

	protected async measureBox(layout: Node) {
		if (
			layout instanceof Image ||
			layout.hasFlowBreak ||
			(layout.fixedHeight >= 0 && layout.settings.width !== 'fit-content')
		) {
			return {
				width: layout.width,
				height: layout.fixedHeight >= 0 ? layout.fixedHeight : layout.height,
			};
		}
		const body = await layout.toTypst(false, false, undefined, 0, 0);
		const available = this.length(
			layout instanceof Page
				? layout.width
				: (layout.parent?.innerWidth ?? this.contentWidth),
		);
		const [[width, height]] = await this.#query<[number, number]>(
			`${this.#textDefaults}#context {let size = measure([${body}], width: ${available}); [#metadata((size.width / 1pt, size.height / 1pt)) <pdf-lib-size>]}`,
			{ files: await this.#files() },
			'<pdf-lib-size>',
		);
		return { width, height };
	}

	#asset(source: string) {
		return cachedResource(this.#assets, source, async () => {
			const name = `assets/image-${this.#assetId++}`;
			const bytes = await loadImageBytes(source, undefined, this.downloads);
			// SVG text can inherit italic styling from CSS, independent of node settings.
			if (
				bytes[0] !== 0x89 &&
				bytes[0] !== 0xff &&
				/<(?:[\w.-]+:)?text\b/.test(new TextDecoder().decode(bytes))
			)
				this.#requireStyle('both');
			return { name, bytes };
		});
	}

	/** @internal Load fixed-size artwork without requiring intrinsic dimensions. */
	async preloadImage(source: string) {
		await this.#asset(source);
	}

	async getSvgDimensions(
		source: string,
	): Promise<{ width: number; height: number }> {
		const { bytes } = await this.#asset(svgSource(source));
		return svgDimensions(new TextDecoder().decode(bytes));
	}

	async getImageDimensions(
		source: string,
	): Promise<{ width: number; height: number }> {
		const { bytes } = await this.#asset(source);
		const { format, width, height } = rasterInfo(bytes);
		if (!['JPEG', 'PNG', 'WEBP', 'GIF'].includes(format))
			throw new Error(`Unsupported Typst image format: ${format}.`);
		return { width, height };
	}

	/** @internal */
	async image(
		source: string,
		width: string,
		height: string,
		fit = 'stretch',
		alt?: string,
	) {
		const { name } = await this.#asset(source);
		const image = `#image(${quoted(name)}, width: ${width}, height: ${height}, fit: ${quoted(fit)}${typstImageAlt(alt)})`;
		if (this.options.pdfStandard === 'ua-1') {
			if (alt === '') return `#pdf.artifact[${image}]`;
			if (typeof alt === 'string' && !alt.trim())
				throw new Error(
					'PDF/UA-1: provide meaningful alt text or use alt: "" for a decorative image.',
				);
		}
		return image;
	}

	#place(source: string, x: number, y: number) {
		if (!this.#placement)
			throw new Error(
				'Absolute rendering is only available inside a Typst page decoration.',
			);
		this.#placement.push(
			x || y ? `#move(dx: ${x}pt, dy: ${y}pt)[${source}]` : source,
		);
	}

	/** @internal */
	async placeNode(node: Node, x: number, y: number, last: boolean) {
		node.renderedAtHeight =
			node.fixedHeight >= 0 ? node.fixedHeight : node.height;
		this.#place(await node.toTypst(last), x, y);
	}

	async #decoration(node: Node, path: string, prefix: string, sample = false) {
		const entries = this.#inspect(node, path);
		if (this.#diagnostics.errors.length) return '';
		if (sample) for (const entry of entries) entry.node.measurementOnly = true;
		await node.prepareForRender();
		checkWidths(
			entries,
			this.contentWidth,
			Row,
			this.#diagnostics.errors,
			(node) => (node.settings.width === 'fit-content' ? 0 : node.width),
		);
		const grids = entries.filter(({ node }) => node instanceof GridLayout);
		if (grids.length && !this.#diagnostics.errors.length)
			await this.#checkLayout(grids, Infinity, prefix);
		if (this.#diagnostics.errors.length) return '';
		this.#placement = [];
		try {
			await node.render(0, 0);
			return this.#placement.join('\n');
		} finally {
			this.#placement = undefined;
		}
	}

	async #files() {
		return Object.fromEntries(
			(await Promise.all(this.#assets.values())).map(({ name, bytes }) => [
				name,
				bytes,
			]),
		);
	}

	async #query<T>(
		source: string,
		options: TypstDocumentOptions,
		selector: string,
	) {
		const { compile } = await this.#loadCompiler();
		return compile<T>(source, { ...options, metrics: this.#metrics }, selector);
	}

	#loadCompiler() {
		const { wasmUrl, fontPreset } = this.options;
		if (!wasmUrl && !this.#fonts.length)
			return getDefaultCompiler(fontPreset, this.#styles);
		this.#compiler ??= createCompiler(
			{
				wasmUrl,
				fontPreset,
				fonts: this.#fonts,
			},
			this.#styles,
		).catch((error) => {
			this.#compiler = undefined;
			throw error;
		});
		return this.#compiler;
	}

	#ignoredBodyNodes = new WeakSet<Node>();
	#nativeEmptyNodes = new WeakSet<Node>();
	#inspect(
		node: Node,
		path: string,
		mode: 'flow' | 'page' | 'decoration' = 'decoration',
		layoutPath = path,
	) {
		return inspectLayout(
			node,
			path,
			mode === 'flow',
			{ Column, Page, PageBreak },
			this.#diagnostics,
			this,
			mode === 'page',
			layoutPath,
		);
	}

	// In a fixed column the natural flex bases also give us the content height
	// for overflow checks. Leave unknown widths and non-text bases to Typst.
	async #flexHeights(nodes: Node[]) {
		const heights = new Map<Node, number>();
		const probes: LabelProbe[] = [];
		for (const node of nodes) {
			if (
				!(node.parent instanceof Column) ||
				node.parent.fixedHeight < 0 ||
				node.parent.settings.width === 'fit-content' ||
				!node.settings.flexGrow ||
				node.fixedHeight >= 0 ||
				node.minHeight
			)
				continue;
			if (
				node instanceof Text &&
				node.plainText &&
				node.fontBox !== undefined &&
				node.settings.textAlign === 'left' &&
				node.settings.width === 'fit-content' &&
				node.settings.maxWidth === undefined
			) {
				probes.push({ node, width: node.parent.innerWidth });
			} else if (node instanceof Row) {
				const size = node.fittedLabel?.intrinsicSize;
				if (size) heights.set(node, node.totalInsetY + size.height);
			}
		}
		if (!heights.size && !probes.length) return heights;
		if (probes.length) await this.#measureLabels(probes, 'height');
		for (const { node, measuredHeight } of probes)
			if (measuredHeight !== undefined) heights.set(node, measuredHeight);
		for (const [node, height] of heights) node.flexHeight = height;
		for (const node of nodes) {
			if (
				node instanceof Column &&
				node.constructor === Column &&
				node.fixedHeight >= 0 &&
				!node.minHeight &&
				node.layoutChildren.length &&
				node.layoutChildren.every(
					(child) =>
						heights.has(child) &&
						!child.flowMarginTop &&
						!child.flowMarginBottom,
				)
			) {
				const gap = node.settings.rowGap ?? node.settings.gap ?? 0;
				heights.set(
					node,
					node.layoutChildren.reduce(
						(sum, child) => sum + (child.flexHeight ?? 0),
						node.totalInsetY + (node.layoutChildren.length - 1) * gap,
					),
				);
			}
		}
		return heights;
	}

	// Horizontal stacks cannot fragment. Only substitute them when the entire
	// text layout starts on a fresh page and fits at its actual track widths.
	async #fitStacks(nodes: Node[], available: number) {
		if (!this.useBundledFonts || this.language) return;
		const probes: LabelProbe[] = [];
		const pages: { sheet: Column; rows: Row[] }[] = [];
		for (const [i, sheet] of nodes.entries()) {
			if (
				!(sheet instanceof Column) ||
				sheet.constructor !== Column ||
				(i && !(nodes[i - 1] instanceof PageBreak)) ||
				!sheet.layoutChildren.some(
					(child) => child instanceof Row && child.nodes[0] instanceof Column,
				)
			)
				continue;
			const rows: Row[] = [];
			const start = probes.length;
			function collect(node: Node): boolean {
				if (
					node.flowMarginTop ||
					node.flowMarginBottom ||
					node.minHeight ||
					!node.splittable ||
					node.breakAfter !== 'auto' ||
					node.settings.fillLastPage
				)
					return false;
				if (node instanceof Text) {
					if (
						!node.plainText ||
						!node.fontBox ||
						node.settings.textAlign !== 'left' ||
						!node.parent
					)
						return false;
					const width =
						node.settings.width === 'fit-content'
							? node.parent.innerWidth
							: node.width;
					if (node.maxWidth < width || width <= 0) return false;
					probes.push({ node, width });
					return true;
				}
				if (
					!(node instanceof Column || node instanceof Row) ||
					node.settings.width === 'fit-content' ||
					!node.layoutChildren.length ||
					node.settings.href ||
					node.settings.backgroundColor ||
					node.borderFrame()
				)
					return false;
				if (node instanceof Row) {
					if (
						node.constructor !== Row ||
						node.settings.flexWrap === 'wrap' ||
						node.nodes.length < 2 ||
						!node.nodes.every((child) => child instanceof Column) ||
						Math.abs(node.remainingWidth()) > 1e-8
					)
						return false;
					rows.push(node);
				} else if (node.constructor !== Column || node.needsHeight)
					return false;
				return node.layoutChildren.every((child) => {
					const align = alignment(
						node.settings.alignItems,
						child.settings.alignSelf,
					);
					return align !== 'center' && align !== 'end' && collect(child);
				});
			}
			if (collect(sheet)) pages.push({ rows, sheet });
			else probes.length = start;
		}
		if (probes.length) await this.#measureLabels(probes, 'height');
		if (probes.some((probe) => probe.measuredHeight === undefined)) return;
		for (const probe of probes) probe.node.flexHeight = probe.measuredHeight;
		for (const { rows, sheet } of pages)
			if (sheet.height < available - 0.01)
				for (const row of rows) row.fitsPage = true;
	}

	async #checkLayout(
		entries: ReturnType<typeof inspectLayout<Node>>,
		height: number,
		prefix: string,
		pending?: HeightCheck[],
		bodyBottom?: number,
	) {
		const limits = heightLimits(entries, height);
		const nodes = limits.map(({ node }) => node);
		// Wait until enclosing grids have captured their final cell markup.
		for (const node of nodes)
			if (node instanceof GridLayout) await node.prepareLinkProbes();
		await this.#measureLabels(nodes, 'fontBox');
		const heights = await this.#flexHeights(nodes);
		const derivedChecks: {
			entry: (typeof limits)[number];
			height: () => number | undefined;
		}[] = [];
		const wrappedCells = new Set<Node>();
		for (const entry of limits) {
			if (entry.breakable) checkHeight(entry, 0, this.#diagnostics.errors);
			// If one cell needs the track height, any sibling can determine it.
			if (!(entry.node instanceof Row)) continue;
			for (const line of entry.node.wraps) {
				if (!line.nodes.some((child) => line.needsCellHeight(child))) continue;
				for (const child of line.nodes) wrappedCells.add(child);
			}
		}
		const { expressions, measure } = measurementBatch();
		// Cell probes already measure the full, indivisible subtree. In tree order,
		// only propagate that coverage through containers whose height follows content.
		const covered = new Set<Node>();
		const widths = new Map<Node, number>();
		// A Row needs exact track widths. Elsewhere text is capped by its
		// parent, except for root text with a cap wider than the page body.
		const probes = limits.flatMap((entry) => {
			const { node, parent, breakable } = entry;
			// Plain boxes and prepared images have known natural heights.
			if (
				node.constructor === Node ||
				node.constructor === Image ||
				node.constructor === Svg
			) {
				checkHeight(entry, entry.node.height, this.#diagnostics.errors);
				return [];
			}
			const inCell =
				parent && (parent instanceof GridLayout || covered.has(parent));
			if (
				inCell &&
				node.fixedHeight < 0 &&
				(node instanceof Column || node instanceof Row)
			)
				covered.add(node);
			// Wrapping can only add lines. If explicit lines already exceed the
			// region, there is no need to lay out the column to decide if it splits.
			if (
				breakable &&
				parent instanceof Row &&
				node instanceof Column &&
				parent.needsCellHeight(node)
			) {
				for (const child of node.layoutChildren) {
					if (
						child instanceof Text &&
						child.splittable &&
						child.fontBox !== undefined &&
						child.lines.filter((line) => line.trim()).length * child.fontBox >
							entry.limit + 0.01
					) {
						node.fragmented = true;
						break;
					}
				}
			}
			// Cell probes resolve both emptiness and the full height of ordinary grids.
			if (node instanceof GridLayout && (breakable || node.canSumRows)) {
				if (!breakable && !inCell)
					derivedChecks.push({ entry, height: () => heights.get(node) });
				return [];
			}
			const height =
				(!breakable && (!inCell || node.fixedHeight >= 0)) ||
				node.layoutContent === undefined ||
				// A taller, non-stretched sibling can also force a row to fragment.
				(breakable &&
					node instanceof Row &&
					!node.wraps.length &&
					node.nodes.some((child) => node.needsCellHeight(child))) ||
				(breakable && wrappedCells.has(node));
			if (node instanceof Text && node.fittedWidth !== undefined) {
				widths.set(node, node.fittedWidth - 0.01);
				if (!height) return [];
				if (
					node.intrinsicSize &&
					!breakable &&
					!node.minHeight &&
					node.fixedHeight < 0
				) {
					heights.set(node, node.intrinsicSize.height);
					checkHeight(
						entry,
						node.intrinsicSize.height,
						this.#diagnostics.errors,
					);
					return [];
				}
			}
			const width =
				node.fittedWidth === undefined &&
				node.settings.width === 'fit-content' &&
				(!(node instanceof Text) ||
					parent instanceof Row ||
					(!parent && node.maxWidth > this.contentWidth));
			const known = heights.get(node);
			if (height && !width && known !== undefined) {
				if (!breakable) checkHeight(entry, known, this.#diagnostics.errors);
				return [];
			}
			// Fixed tracks determine the row height; each child still needs its
			// own natural-height check for overflow inside that allocation.
			if (
				!breakable &&
				!width &&
				!inCell &&
				node instanceof Row &&
				node.hasFixedColumns
			) {
				checkHeight(entry, node.height, this.#diagnostics.errors);
				return [];
			}
			if (
				!breakable &&
				!inCell &&
				!width &&
				node instanceof Column &&
				node.constructor === Column &&
				!node.minHeight
			) {
				// Capture visible siblings before checkFit resolves empty auto tracks.
				const children = node.layoutChildren.filter(
					(child) => !child.emptyFlowBox,
				);
				// In an unbounded natural-height probe auto margins take no space.
				// Keep independent explicit pages in the shared deferred batch.
				const fixedStack =
					(!pending || node.settings.flexGrow) &&
					node.fixedHeight >= 0 &&
					node.settings.width !== 'fit-content' &&
					children.length > 0 &&
					children.every(
						(child) =>
							child instanceof Text &&
							child.constructor === Text &&
							child.settings.width !== 'fit-content' &&
							!child.settings.linkFactory &&
							!child.settings.flexGrow,
					);
				const gridStack =
					!node.needsHeight &&
					children.some((child) => child instanceof GridLayout) &&
					children.every((child) =>
						child instanceof GridLayout
							? child.canSumRows
							: child instanceof Text &&
								child.fixedHeight < 0 &&
								!child.settings.linkFactory,
					);
				if (fixedStack || gridStack) {
					derivedChecks.push({
						entry,
						height: () => node.measuredStackHeight(children, heights),
					});
					return [];
				}
			}
			return height || width ? [{ ...entry, height, width }] : [];
		});
		// Independent height checks need no result during markup generation.
		// Keep flex bases, fragmentation, empty boxes and local templates synchronous.
		const defer =
			pending &&
			!derivedChecks.length &&
			!limits.some(({ node }) => node instanceof GridLayout) &&
			probes.every(
				({ node, width, breakable }) =>
					!width &&
					!breakable &&
					node.layoutContent !== undefined &&
					!node.settings.flexGrow,
			);
		// A parent probe embeds its children's blocks. Share the markup, not the
		// dimensions: each placement still measures at its own available width.
		const blocks = measurementBatch();
		const reference = (source: string) =>
			`#pdf-lib-probe-${blocks.measure(source)}`;
		if (!defer) {
			const measured = new Set(probes.map(({ node }) => node));
			for (const { node, parent } of probes)
				if (parent && measured.has(parent) && shareable(node))
					node.measurementBlock = reference;
		}
		this.measuringBody = true;
		const sources = await Promise.all(
			probes.map(async (entry) => {
				const { node, parent, height, width } = entry;
				const source = await node.toTypst(false, false, undefined, 0, 0, true);
				if (defer) {
					return source;
				}
				const available = this.length(
					Math.max(0, parent?.innerWidth ?? this.contentWidth),
				);
				return `{
				let body = [${source}]
				(${height ? `measure(block(width: ${available}, body)).height / 1pt` : '0'}, ${width ? 'measure(body).width / 1pt' : '0'})
			}`;
			}),
		).finally(() => {
			this.measuringBody = false;
			for (const { node } of probes)
				if (node.measurementBlock === reference)
					node.measurementBlock = undefined;
		});
		for (const [source, index] of blocks.expressions)
			prefix += `#let pdf-lib-probe-${index} = [${source}]\n`;
		if (defer) {
			for (const [i, entry] of probes.entries())
				pending.push({
					entry,
					node: entry.node,
					source: sources[i],
					width: Math.max(0, entry.parent?.innerWidth ?? this.contentWidth),
				});
			checkWidths(
				entries,
				this.contentWidth,
				Row,
				this.#diagnostics.errors,
				(node) => widths.get(node) ?? node.width,
			);
			return;
		}
		const indices = sources.map(measure);
		const textCells = measurementBatch();
		const labels = new Set<string>();
		if (!this.language && this.useBundledFonts) {
			for (const { node } of limits)
				if (node instanceof GridLayout) node.collectLabels(labels);
		}
		const natural = labels.size
			? (await this.#loadCompiler()).measureLabels(labels, this.fontSize)
			: undefined;
		const grids = limits.flatMap(({ node, path, limit, breakable }) =>
			node instanceof GridLayout
				? [
						{
							node,
							path,
							limit,
							breakable,
							cells: node.fitProbes(measure, textCells.measure, natural),
						},
					]
				: [],
		);
		const lines = limits.flatMap((entry) => {
			if (
				entry.breakable &&
				entry.node instanceof Text &&
				entry.node.fontBox !== undefined
			) {
				checkHeight(
					{ ...entry, breakable: false },
					entry.node.fontBox,
					this.#diagnostics.errors,
				);
				return [];
			}
			const source =
				entry.breakable && entry.node instanceof Text && entry.node.lineProbe();
			return source
				? [
						{
							...entry,
							index: measure(`(measure([${source}]).height / 1pt, 0)`),
						},
					]
				: [];
		});
		let sizes: [number, number][] = [];
		let cellSizes: [number, number][] = [];
		if (expressions.size || textCells.expressions.size) {
			const query = (batch: Map<string, number>) =>
				`#context [#metadata((${[...batch.keys()].join(',\n')}${batch.size ? ',' : ''})) <pdf-lib-body-sizes>]`;
			const cells = textCells.expressions.size
				? cellMeasurement(this, query(textCells.expressions))
				: '';
			[sizes, cellSizes = []] = await this.#query<[number, number][]>(
				`${prefix}${query(expressions)}\n${cells}`,
				{ files: probes.length || grids.length ? await this.#files() : {} },
				'<pdf-lib-body-sizes>',
			);
			for (const entry of lines) {
				checkHeight(
					{ ...entry, breakable: false },
					sizes[entry.index][0] + entry.node.totalInsetY,
					this.#diagnostics.errors,
				);
			}
			for (const [i, entry] of probes.entries()) {
				const { node } = entry;
				const [height, width] = sizes[indices[i]];
				if (node.layoutContent === undefined && height === 0)
					this.#nativeEmptyNodes.add(node);
				if (entry.width) widths.set(node, width - 0.01);
				// Reuse only complete, nonfragmenting text layouts. A fitted column
				// can shrink after preflight, changing the available line width.
				if (entry.height && !entry.breakable && node.fixedHeight < 0) {
					if (node instanceof Text) heights.set(node, height);
					const parent = entry.parent;
					if (
						node instanceof Text &&
						entry.width &&
						parent instanceof Row &&
						node.settings.writingMode === 'horizontal-tb'
					)
						node.fittedWidth = width;
					if (
						parent instanceof Column &&
						parent.fixedHeight >= 0 &&
						parent.settings.width !== 'fit-content' &&
						node.settings.flexGrow &&
						(node instanceof Text ||
							(node instanceof Row &&
								!node.wraps.length &&
								node.nodes.every((child) => child instanceof Text)))
					)
						node.flexHeight = height;
				}
				// A nonbreaking grid cell can stretch, but cannot span pages.
				if (entry.breakable && height > entry.limit) node.fragmented = true;
				if (entry.height && (node instanceof Row || wrappedCells.has(node)))
					heights.set(node, height);
				if (!entry.breakable)
					checkHeight(entry, height, this.#diagnostics.errors);
			}
		}
		for (const { node, breakable, limit } of limits) {
			if (bodyBottom === undefined) break;
			if (!breakable || !(node instanceof Row)) continue;
			node.gridPageHeight = limit - node.totalInsetY;
			for (const line of node.wraps) line.gridPageHeight = node.gridPageHeight;
			if (node.fragmented) continue;
			// The grid starts inside the row's top inset, after all ancestor top insets.
			let bottom = bodyBottom - node.insets.bottom;
			for (let parent = node.parent; parent; parent = parent.parent)
				bottom -= parent.insets.bottom;
			const height = heights.get(node);
			if (height !== undefined)
				node.latestGridStart = bottom - height + node.totalInsetY;
			for (const line of node.wraps) {
				if (!wrappedCells.has(line.nodes[0])) continue;
				const tallest = Math.max(
					...line.nodes.map((child) => heights.get(child) ?? child.totalHeight),
				);
				line.latestGridStart = bottom - tallest;
			}
		}
		for (const { node, path, limit, breakable, cells } of grids) {
			const error = node.checkFit(cells, sizes, cellSizes, limit, breakable);
			if (error) this.#diagnostics.errors.push({ ...error, path });
			else if (!breakable) {
				const height = node.measuredHeight;
				if (height !== undefined) heights.set(node, height);
			}
		}
		for (const { entry, height } of derivedChecks) {
			const resolved = height();
			if (resolved !== undefined)
				checkHeight(entry, resolved, this.#diagnostics.errors);
		}
		checkWidths(
			entries,
			this.contentWidth,
			Row,
			this.#diagnostics.errors,
			(node) => widths.get(node) ?? node.width,
		);
	}
	/** @internal Used for native content without JavaScript height metrics. */
	isNativeEmpty(node: Node) {
		return this.#nativeEmptyNodes.has(node);
	}
	#omitEmptyBodyNode(node: Node): boolean {
		if (!node.emptyFlowBox) return false;
		if (!this.#ignoredBodyNodes.has(node)) {
			this.#ignoredBodyNodes.add(node);
			this.#diagnostics.warnings.push({
				code: 'empty-body-node',
				message: `Skipping zero-height body node (${node.constructor.name}).`,
			});
		}
		return true;
	}

	// One plain paragraph per sheet, separated by explicit breaks. Measure at
	// the actual width; a paragraph that might fragment needs native pagination.
	async #paragraphPages(nodes: Node[]) {
		if (
			!this.useBundledFonts ||
			this.language ||
			nodes.length < 3 ||
			nodes.length % 2 !== 1 ||
			this.contentWidth <= 0
		)
			return;
		const probes: LabelProbe[] = [];
		for (const [i, node] of nodes.entries()) {
			if (i % 2) {
				if (node.constructor !== PageBreak) return;
				continue;
			}
			if (
				!(node instanceof Text) ||
				!node.plainText ||
				!node.plainLabel ||
				!node.splittable ||
				!node.canUseNaturalWidth ||
				node.settings.width !== 'fit-content' ||
				node.settings.fillLastPage
			)
				return;
			probes.push({ node, width: this.contentWidth });
		}
		await this.#measureLabels(probes, 'height');
		let tallest = 0;
		for (const { measuredHeight } of probes) {
			if (measuredHeight === undefined || measuredHeight <= 0) return;
			tallest = Math.max(tallest, measuredHeight);
		}
		return { count: probes.length, tallest };
	}

	async #render(
		headerHeights: DecorationHeights,
		footerHeights: DecorationHeights,
	) {
		const { pdfStandard, title, language, author } = this.options;
		this.#links = [];
		if (pdfStandard === 'ua-1' && (!title?.trim() || !language?.trim()))
			throw new Error('PDF/UA-1 requires a non-empty title and language.');
		const { entries, closing } = await this.placeBody(
			headerHeights,
			footerHeights,
		);
		if (this.header)
			this.#header = {
				node: this.placeDecoration(this.header.node, true),
				options: pointSettings(this.header.options, 'height', 'marginBottom'),
			};
		if (this.footer)
			this.#footer = {
				node: this.placeDecoration(this.footer.node, true),
				options: pointSettings(this.footer.options, 'height', 'marginTop'),
			};
		if (closing)
			this.#end = {
				node: closing,
				background: this.end?.background,
			};
		this.#ignoredBodyNodes = new WeakSet();
		this.#nativeEmptyNodes = new WeakSet();
		checkGeometry(
			{
				...this.margins,
				headerHeight: this.#header?.options.height,
				footerHeight: this.#footer?.options.height,
				headerGap: this.#headerGap,
				footerGap: this.#footerGap,
			},
			'renderer',
			this.#diagnostics.errors,
		);
		// Input errors refer to document entries; layout errors refer to sections.
		const sections: Section[] = [];
		const newFlow = (): Section => ({
			size: this.pageSize,
			explicit: false,
			nodes: [],
			layout: [],
		});
		let flow = newFlow();
		for (const [i, entry] of entries.entries()) {
			if (entry instanceof Node) {
				const path = `body[${sections.length}][${flow.nodes.length}]`;
				flow.nodes.push(entry);
				const tree = this.#inspect(entry, `body[${i}]`, 'flow', path);
				for (const item of tree) flow.layout.push(item);
				continue;
			}
			if (flow.nodes.length) {
				sections.push(flow);
				flow = newFlow();
			}
			const page: Section = {
				size: entry.size,
				explicit: true,
				nodes: [],
				layout: [],
			};
			sections.push(page);
			if (typeof entry.content === 'function') page.factory = entry.content;
			else {
				page.nodes.push(entry.content);
				page.layout = this.#inspect(
					entry.content,
					`explicitPage[${i + 1}]`,
					'page',
					`explicitPage[${sections.length}]`,
				);
			}
		}
		if (flow.nodes.length || !sections.length || this.#end) sections.push(flow);
		if (this.#header?.node instanceof Node)
			this.#inspect(this.#header.node, 'header');
		if (this.#footer?.node instanceof Node)
			this.#inspect(this.#footer.node, 'footer');
		if (this.#end) this.#inspect(this.#end.node, 'endOfDocument');
		if (this.#diagnostics.errors.length) return null;
		const background = this.options.backgroundImage
			? await this.image(this.options.backgroundImage, '100%', '100%')
			: '';

		const metadata = [
			title === undefined ? '' : `title: text(${quoted(title)})`,
			author === undefined ? '' : `author: ${quoted(author)}`,
		].filter(Boolean);
		const documentSettings = metadata.length
			? `#set document(${metadata.join(', ')})\n`
			: '';
		const prefix = documentSettings + this.#textDefaults;
		const { marginTop, marginRight, marginBottom, marginLeft } = this.margins;
		const left = this.length(marginLeft);
		const right = this.length(marginRight);
		const headerFactory =
			typeof this.#header?.node === 'function' ? this.#header.node : undefined;
		const footerFactory =
			typeof this.#footer?.node === 'function' ? this.#footer.node : undefined;
		// Explicit pages have already been constrained to one unbreakable body.
		const fixedPages = sections.every((section) => section.explicit);
		const paragraphs =
			(headerFactory || footerFactory) && sections.length === 1 && !this.#end
				? await this.#paragraphPages(flow.nodes)
				: undefined;
		const measureHeights = async (probes: (HeightProbe | undefined)[]) => {
			const labels = probes.filter((probe): probe is HeightProbe => {
				if (!probe?.source) return false;
				const { node } = probe;
				return (
					node instanceof Text &&
					node.constructor === Text &&
					node.settings.textAlign === 'left' &&
					node.settings.width === 'fit-content' &&
					node.fixedHeight < 0 &&
					!node.minHeight &&
					!node.flowMarginTop &&
					!node.flowMarginBottom &&
					node.settings.maxWidth === undefined &&
					!node.parent
				);
			});
			await this.#measureLabels(labels, 'height');
			const known = probes.map((probe) =>
				probe?.source ? probe.measuredHeight : 0,
			);
			if (known.every((h) => h !== undefined)) return known;
			const measures = probes.map((probe, i) =>
				probe && known[i] === undefined
					? `measure(block(width: ${this.length(probe.width)})[${probe.source}]).height / 1pt,`
					: `${known[i]},`,
			);
			const [sizes] = await this.#query<number[]>(
				`${prefix}#context [#metadata((${measures.join('')})) <pdf-lib-decoration>]`,
				{ files: await this.#files() },
				'<pdf-lib-decoration>',
			);
			return sizes;
		};
		const checkDecorationHeight = (
			height: number,
			reserved: number,
			path: string,
		) => {
			if (height > reserved + 0.01)
				this.#diagnostics.errors.push({
					code: 'vertical-overflow',
					path,
					message: `${path} needs ${height.toFixed(2)} pt; reserved height is ${reserved.toFixed(2)} pt.${path.includes('[') ? ` Set an explicit ${path.split('[')[0]} height that fits all pages.` : ''}`,
				});
		};
		const decorations = new Map<
			string,
			{
				size: PageDimensions;
				head: string;
				foot: string;
				top: number;
				bottom: number;
			}
		>();
		const slots = {
			header: {
				decoration: this.#header,
				heights: headerHeights,
				edge: 'top',
				inset: marginTop + this.#headerGap,
			},
			footer: {
				decoration: this.#footer,
				heights: footerHeights,
				edge: 'bottom',
				inset: marginBottom + this.#footerGap,
			},
		} as const;
		const sample = async (slot: keyof typeof slots, pageNumber: number) => {
			const { decoration, heights } = slots[slot];
			if (!decoration) return;
			let { node } = decoration;
			if (typeof node === 'function') {
				// Only unknown page counts need an estimate before the first layout.
				if (
					fixedPages ||
					paragraphs ||
					decoration.options.height !== undefined ||
					!heights.canSample
				)
					return;
				node = node({ pageNumber, totalPages: sections.length });
			}
			const source = await this.#decoration(
				node,
				slot,
				prefix,
				typeof decoration.node === 'function',
			);
			return { node, source, width: this.contentWidth };
		};
		for (const [index, { size }] of sections.entries()) {
			const key = size.join(',');
			if (decorations.has(key)) continue;
			this.activePageSize = size;
			const head = await sample('header', index + 1);
			const foot = await sample('footer', index + 1);
			if (this.#diagnostics.errors.length) return null;
			const [headHeight, footHeight] = await measureHeights([head, foot]);
			if (headerFactory && head) headerHeights.sample(key, headHeight);
			if (footerFactory && foot) footerHeights.sample(key, footHeight);
			const top =
				this.#header?.options.height ??
				(headerFactory ? headerHeights.get(key) : headHeight);
			const bottom =
				this.#footer?.options.height ??
				(footerFactory ? footerHeights.get(key) : footHeight);
			if (!headerFactory) checkDecorationHeight(headHeight, top, 'header');
			if (!footerFactory) checkDecorationHeight(footHeight, bottom, 'footer');
			decorations.set(key, {
				size,
				head: head?.source ?? '',
				foot: foot?.source ?? '',
				top: slots.header.inset + top,
				bottom: slots.footer.inset + bottom,
			});
		}

		const decorationFor = (key: string) => {
			const value = decorations.get(key);
			if (!value) throw new Error(`Unknown page size: ${key}`);
			return value;
		};
		const pages: string[] = [];
		const prepareDecorations = async (pageKeys: string[], laidOut: boolean) => {
			const probes: (HeightProbe & {
				slot: keyof typeof slots;
				key: string;
				pageNumber: number;
				path: string;
			})[] = [];
			for (const [i, key] of pageKeys.entries()) {
				this.activePageSize = decorationFor(key).size;
				const fields: string[] = [];
				for (const slot of ['header', 'footer'] as const) {
					const factory = slots[slot].decoration?.node;
					if (typeof factory !== 'function') continue;
					const path = `${slot}[${i + 1}]`;
					const node = factory({
						pageNumber: i + 1,
						totalPages: pageKeys.length,
					});
					const source = await this.#decoration(node, path, prefix);
					if (this.#diagnostics.errors.length) return;
					fields.push(`${slot}: [${source}]`);
					probes.push({
						node,
						source,
						width: this.contentWidth,
						slot,
						key,
						pageNumber: i + 1,
						path,
					});
				}
				pages.push(`(${fields.join(', ')}),`);
			}
			const measured = await measureHeights(probes);
			for (const [i, { slot, key, pageNumber, path }] of probes.entries()) {
				const { decoration, heights, edge, inset } = slots[slot];
				if (decoration?.options.height !== undefined) {
					checkDecorationHeight(measured[i], decoration.options.height, path);
					continue;
				}
				const page = decorationFor(key);
				const height = heights.reserve(
					key,
					pageNumber,
					measured[i],
					laidOut ? page[edge] - inset : undefined,
				);
				if (!laidOut) page[edge] = inset + height;
			}
		};
		if (fixedPages && (headerFactory || footerFactory)) {
			await prepareDecorations(
				sections.map(({ size }) => size.join(',')),
				false,
			);
			if (this.#diagnostics.errors.length) return null;
		} else if (paragraphs) {
			const key = this.pageSize.join(',');
			const decoration = decorationFor(key);
			const available = () =>
				this.pageHeight - decoration.top - decoration.bottom - 0.01;
			if (paragraphs.tallest < available()) {
				await prepareDecorations(Array(paragraphs.count).fill(key), false);
				if (this.#diagnostics.errors.length) return null;
				// Taller decorations can split a paragraph. Keep reservations but recount pages.
				if (paragraphs.tallest >= available()) pages.length = 0;
			}
		}
		const templates: string[] = [];
		const pending: HeightCheck[] = [];
		for (const [index, section] of sections.entries()) {
			const { size, nodes, explicit, factory } = section;
			const key = size.join(',');
			this.activePageSize = size;
			const { head, foot, top, bottom } = decorationFor(key);
			const pageMargins = top + bottom;
			const bodyHeight = this.pageHeight - pageMargins;
			checkPageBody(
				this.contentWidth,
				bodyHeight,
				`section[${index}]`,
				this.#diagnostics.errors,
			);
			if (this.#diagnostics.errors.length) return null;
			if (factory) {
				this.#explicitPageMargins = pageMargins;
				try {
					nodes.push(await factory());
				} finally {
					this.#explicitPageMargins = undefined;
				}
				section.layout = this.#inspect(
					nodes[0],
					`pageFactory[${index}]`,
					'page',
					`explicitPage[${index + 1}]`,
				);
			}
			const { layout } = section;
			const isLast = index === sections.length - 1;
			if (this.#diagnostics.errors.length) return null;
			await Promise.all(nodes.map((node) => node.prepareForRender()));
			const descendants = nodes.flatMap((node) => node.bodyDescendants);
			const layouts = new LayoutTemplates();
			GridLayout.shareCells(
				layout.flatMap(({ node }) =>
					node instanceof GridLayout ? [node] : [],
				),
				layouts,
			);
			await this.#checkLayout(
				layout,
				bodyHeight,
				prefix + layouts.definitions.join(''),
				explicit && sections.length > 1 ? pending : undefined,
				this.pageHeight - bottom,
			);
			if (this.#diagnostics.errors.length) return null;
			if (!explicit && !this.#end) await this.#fitStacks(nodes, bodyHeight);
			for (const { node, parent } of layout) {
				node.paintTemplates = layouts;
				if (
					!parent &&
					node instanceof Column &&
					node.layoutChildren.every(
						(child) =>
							shareable(child) ||
							child.constructor === Image ||
							child.constructor === Svg ||
							child.constructor === RichTextFlow ||
							(child instanceof GridLayout &&
								child.layoutChildren.every(shareable)),
					)
				)
					node.templates = layouts;
				if (node instanceof Row && shareable(node)) node.templates = layouts;
			}
			for (const node of descendants) this.#omitEmptyBodyNode(node);
			const flow = nodes.filter(
				(node) =>
					!this.#omitEmptyBodyNode(node) || (!explicit && node.hasFlowBreak),
			);
			let body = '';
			let lastIndex = flow.length - 1;
			while (
				flow[lastIndex]?.emptyFlowBox ||
				flow[lastIndex] instanceof PageBreak
			)
				lastIndex--;
			for (const [i, node] of flow.entries()) {
				const last = isLast && i === lastIndex && !this.#end;
				const gap = flowGap(node, flow[i - 1]);
				// A standalone full-width column already has the page as its box.
				if (
					!explicit &&
					!this.#end &&
					(!i || flow[i - 1] instanceof PageBreak) &&
					(i === lastIndex || flow[i + 1] instanceof PageBreak) &&
					node instanceof Column &&
					node.canUsePageBox
				) {
					body += `\n${await node.content()}\n`;
					continue;
				}
				const chunks =
					node instanceof PageBreak
						? [node]
						: node instanceof Column && node.hasFlowBreak && !explicit
							? await node.fragments(last, 0, gap)
							: [await node.toTypst(last, false, undefined, 0, gap)];
				for (const chunk of chunks) {
					if (chunk instanceof PageBreak) {
						// A leading weak break inside #page would otherwise create a blank page.
						if (!chunk.skipIfEmpty || body.trim())
							body += `${await chunk.toTypst()}\n`;
					} else body += `\n${chunk}\n`;
				}
			}
			if (isLast && this.#end) {
				await this.#end.node.prepareForRender();
				await this.#checkLayout(
					this.#inspect(this.#end.node, 'endOfDocument'),
					bodyHeight,
					prefix,
				);
				if (this.#diagnostics.errors.length) return null;
				const end = await this.#end.node.toTypst();
				const decorated = this.#end.background
					? await new Node({
							width: this.contentWidth,
							...this.#end.background,
						})
							.attach(this)
							.toTypst(false, false, end)
					: end;
				body += `\n#place(bottom, float: true, clearance: 0pt)[#align(top + left)[${decorated}]]`;
			}
			if (
				!explicit &&
				!body.trim() &&
				sections.length > 1 &&
				nodes.some((node) => node.hasFlowBreak)
			)
				continue;
			// Emit one marker per physical page even when both slots are dynamic.
			const dynamicText = (slot: 'header' | 'footer') => {
				if (fixedPages) return `#pdf-lib-pages.at(${index}).${slot}`;
				const marker =
					slot === 'header' || !headerFactory
						? `[#metadata(${quoted(key)}) <pdf-lib-page>]`
						: 'none';
				return `#context { if pdf-lib-pages.len() == 0 { ${marker} } else { pdf-lib-pages.at(here().page() - 1).${slot} } }`;
			};
			const headerText = headerFactory ? dynamicText('header') : head;
			const footerText = footerFactory ? dynamicText('footer') : foot;
			if (explicit) body = `#block(breakable: false)[${body}]`;
			if (layouts.definitions.length)
				templates.push(layouts.definitions.join(''));
			const header =
				headerText &&
				`#block(height: ${this.length(top)}, inset: (top: ${this.length(marginTop)}))[#align(top)[${headerText}]]`;
			const footer =
				footerText &&
				`#block(height: ${this.length(bottom)}, inset: (bottom: ${this.length(marginBottom)}))[#align(bottom)[${footerText}]]`;
			templates.push(
				`#page(width: ${this.length(size[0])}, height: ${this.length(size[1])}, margin: (left: ${left}, right: ${right}, top: ${this.length(top)}, bottom: ${this.length(bottom)}), fill: ${typstColor(this.options.backgroundColor) ?? 'white'}, background: [${background}], header-ascent: 0pt, footer-descent: 0pt, header: [${header}], footer: [${footer}])[\n${body}\n]`,
			);
		}
		if (pending.length) {
			const heights = await measureHeights(pending);
			for (const [i, { entry }] of pending.entries())
				checkHeight(entry, heights[i], this.#diagnostics.errors);
			if (this.#diagnostics.errors.length) return null;
		}
		const labels: string[] = [];
		// Page and decoration factories can introduce the first font after the probes.
		const source = () =>
			`${documentSettings}${this.#textDefaults}#let pdf-lib-final = true\n#let pdf-lib-labels = (${labels.join('')})\n#let pdf-lib-pages = (${pages.join('')})\n${templates.join('\n')}`;
		let destinations: LinkDestination[] | undefined;
		if ((headerFactory || footerFactory) && !pages.length) {
			// Cache layout metadata, never the text returned by a factory.
			const body = source();
			const compiler = this.#loadCompiler();
			const linkCount = this.#links.length;
			if (
				this.#pagination?.source !== body ||
				this.#pagination.compiler !== compiler ||
				this.#pagination.assetId !== this.#assetId
			) {
				const markers = await this.#query<string | LinkDestination>(
					body,
					{ files: await this.#files() },
					linkCount
						? 'selector(<pdf-lib-page>).or(<pdf-lib-link>)'
						: '<pdf-lib-page>',
				);
				this.#pagination = {
					source: body,
					compiler,
					assetId: this.#assetId,
					keys: markers.filter((marker) => typeof marker === 'string'),
					destinations: markers.filter((marker) => typeof marker !== 'string'),
				};
			}
			await prepareDecorations(this.#pagination.keys, true);
			if (headerHeights.needsLayout || footerHeights.needsLayout) return null;
			// Dynamic decorations can introduce links or load additional font faces.
			if (
				linkCount &&
				this.#links.length === linkCount &&
				this.#loadCompiler() === compiler
			)
				destinations = this.#pagination.destinations;
		}
		if (this.#diagnostics.errors.length) return null;
		const { compile: compiler, overrides } = await this.#loadCompiler();
		if (this.useBundledFonts)
			this.#families.warnFallbackOverride(
				this.#diagnostics.warnings,
				overrides,
			);
		const standard =
			pdfStandard === 'ua-1' ? '#set pdf(standard: "ua-1")\n' : '';
		const files = await this.#files();
		if (this.#links.length) {
			// Only invoke factories that made it into the paginated document, not measurement probes.
			destinations ??= await this.#query<LinkDestination>(
				source(),
				{ files },
				'<pdf-lib-link>',
			);
			labels.push(...this.#links.map(() => 'none,'));
			const { expressions, measure } = measurementBatch();
			const checks = [];
			for (const [index, pageNumber, totalPages] of destinations) {
				const { factory, id, node } = this.#links[index];
				const label = this.linkText(factory, id, pageNumber, totalPages);
				labels[index] = `${quoted(label)},`;
				const sample = node.settings.linkSample;
				if (sample === undefined || sample === label) continue;
				const size = (text: string) =>
					`measure([${node.textLayout([text], 'measure')}])`;
				checks.push({
					id,
					index: measure(`${size(sample || ' ')} != ${size(label)}`),
				});
			}
			if (checks.length) {
				const [changed] = await this.#query<boolean[]>(
					`${this.#textDefaults}#context [#metadata((${[...expressions.keys()].join(',')},)) <pdf-lib-link-sizes>]`,
					{ files },
					'<pdf-lib-link-sizes>',
				);
				for (const { id, index } of checks)
					if (changed[index]) this.changedLinks.add(`#${id}`);
			}
			if (this.changedLinks.size) return null;
		}
		const [pdf, totalPages, warnings] = await compiler(standard + source(), {
			files,
			metrics: this.#metrics,
		});
		this.#diagnostics.warnings.push(...warnings);
		return { pdf: pdf.slice().buffer, totalPages };
	}

	toArrayBuffer(): Promise<RenderResult> {
		this.#pending ??= this.#renderResult().finally(() => {
			this.activePageSize = this.pageSize;
			this.#pending = undefined;
		});
		return this.#pending;
	}

	toUint8Array() {
		return this.toArrayBuffer().then(asUint8Array);
	}

	async #renderResult(): Promise<RenderResult> {
		const start = performance.now();
		this.downloads.reset();
		const metrics: Required<RenderMetrics> = {
			durationMs: 0,
			layoutMs: 0,
			exportMs: 0,
			renderPasses: 0,
			passes: [],
			downloadCount: 0,
			downloadMs: 0,
			typstCompilerCalls: 0,
			typstCompilerMs: 0,
			typstExportMs: 0,
		};
		this.#metrics = metrics;
		const diagnostics: RenderDiagnostics = { errors: [], warnings: [] };
		this.#diagnostics = diagnostics;
		let result = null;
		try {
			result = await this.renderWithDecorations(
				diagnostics,
				metrics,
				(headerHeights, footerHeights) =>
					this.#render(headerHeights, footerHeights),
			);
		} catch (error) {
			if (
				error instanceof Error &&
				'typstDiagnostics' in error &&
				Array.isArray(error.typstDiagnostics)
			) {
				for (const diagnostic of error.typstDiagnostics as Diagnostic[]) {
					if (diagnostic.code === 'typst-warning') {
						diagnostics.warnings.push(diagnostic);
						continue;
					}
					const missing = diagnostic.message.match(
						/label `<pdf-lib-target:(.*?)>` does not exist/,
					);
					const overflow = [
						textOverflow,
						pageOverflow,
						referenceOverflow,
						referenceVerticalOverflow,
					].find((reason) =>
						diagnostic.message.includes(`panicked with: ${reason}`),
					);
					if (missing) {
						diagnostic.code = 'invalid-reference';
						diagnostic.message = `Unknown reference: #${missing[1]}`;
					} else if (overflow) {
						diagnostic.code =
							overflow === referenceVerticalOverflow
								? 'vertical-overflow'
								: 'horizontal-overflow';
						diagnostic.message = overflow;
					}
					diagnostics.errors.push(diagnostic);
				}
			} else recordRenderFailure(diagnostics, error);
		}
		this.#metrics = undefined;
		metrics.downloadCount = this.downloads.count;
		metrics.downloadMs = this.downloads.durationMs;
		metrics.durationMs = performance.now() - start;
		metrics.exportMs = metrics.typstExportMs;
		metrics.layoutMs = metrics.durationMs - metrics.exportMs;
		return {
			pdf: result?.pdf ?? null,
			totalPages: result?.totalPages ?? null,
			diagnostics,
			metrics,
		};
	}
}
