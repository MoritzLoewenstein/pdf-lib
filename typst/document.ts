import { validateBackgroundImage } from '../shared/background.ts';
import type { LinkFactory } from '../shared/contents.ts';
import { type DecorationHeights, Document } from '../shared/document.ts';
import { cachedResource } from '../shared/download.ts';
import { bundledFontFamily } from '../shared/font-preset.ts';
import { loadImageBytes, rasterInfo } from '../shared/image-source.ts';
import {
	checkGeometry,
	checkPageBody,
	checkWidths,
	inspectLayout,
	type RenderDiagnostics,
} from '../shared/layout-diagnostics.ts';
import {
	type Length,
	type PointSettings,
	pointSettings,
	points,
} from '../shared/length.ts';
import type { Node as AuthoredNode } from '../shared/nodes.ts';
import type { PageDimensions } from '../shared/page-size.ts';
import type {
	PageRenderContext,
	RendererOptions as SharedRendererOptions,
} from '../shared/renderer.ts';
import { svgDimensions, svgSource } from '../shared/svg.ts';
import {
	type AutoLinkBehavior,
	DEFAULT_DECORATION_MARGIN,
	DEFAULT_FONT_SIZE,
	type FontFaceOptions,
	type FooterOptions,
	type HeaderOptions,
} from '../shared/types.ts';
import { backgroundLayer } from './background.ts';
import type { BundledStyles, TypstRendererOptions } from './compiler.ts';
import type { LabelBatch } from './computations.ts';
import {
	bundledEdges,
	quoted,
	textOverflow,
	typstImageAlt,
	typstLanguage,
	typstParagraphs,
} from './delta-to-typst.ts';
import { type DirectItem, directFlow, rgba } from './direct.ts';
import { directBackground } from './direct-image.ts';
import { exportNode } from './export-nodes.ts';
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
import { GridBase } from './table.ts';

export interface RendererOptions
	extends SharedRendererOptions,
		Pick<TypstRendererOptions, 'wasmUrl'> {
	/** Export PDF/UA-1 with Typst's accessibility checks. Requires title and language. */
	pdfStandard?: 'ua-1';
	/** Experimental: build native Typst elements instead of generating source. */
	direct?: boolean;
	/** Browser URL for the optional direct layout module, separate from wasmUrl. */
	directWasmUrl?: string | URL;
}
type Decoration = Node | ((context: PageRenderContext) => Node);
type Section = {
	size: PageDimensions;
	explicit: boolean;
	nodes: Node[];
	layout: ReturnType<typeof inspectLayout<Node>>;
	factory?: () => Node | Promise<Node>;
};

export function imageDimensions(bytes: Uint8Array) {
	const { format, width, height } = rasterInfo(bytes);
	if (!['JPEG', 'PNG', 'WEBP', 'GIF'].includes(format))
		throw new Error(`Unsupported Typst image format: ${format}.`);
	return { width, height };
}

// Measure in the paragraph's actual font, tracking and region. Slicing the
// source in JS would miss soft breaks and might cut a grapheme in half.
const limitText = `#let pdf-lib-limit(value, clamp, nowrap, marker, advance, cap, available, hint, words-fit) = layout(region => {
  let width = calc.min(region.width, cap)
  let first = measure([H]).height
  let limit = clamp
  if available != none {
    let count = 1 + calc.floor((available - first + 0.001pt) / advance)
    if count < 1 { return [] }
    limit = if clamp == none { count } else { calc.min(count, clamp) }
  }
  // Typst caps measured widths. Probe just beyond the edge to detect overflow.
  let overwide(content) = measure(par(justify: false, content), width: width + 0.01pt).width > width + 0.005pt
  let single(s) = measure(text(s)).width <= width + 0.001pt
  let line(s) = if s == "" { box(width: 0pt, hide([H])) } else { text(s) }
  let shorten(s, force, count, suffix: marker) = {
    let fits(candidate) = {
      if count == 1 { return single(candidate) }
      let content = text(candidate)
      let size = measure(content, width: width)
      size.height <= first + (count - 1) * advance + 0.01pt and (size.width < width or not overwide(content))
    }
    if not force and fits(s) { return s }
    if marker == none {
      if fits(s) { return s }
      panic("${textOverflow}")
    }
    let chars = s.clusters()
    let prefix(n) = chars.slice(0, n).join("").trim(at: end) + suffix
    let low = 0
    let high = chars.len()
    // Try the estimated boundary and its neighbor before bisecting.
    if hint > 0 and hint < high {
      if fits(prefix(hint + 1)) {
        low = hint + 1
        if low == high or not fits(prefix(low + 1)) { return prefix(low) }
      } else {
        if fits(prefix(hint)) { return prefix(hint) }
        high = hint - 1
      }
    }
    while low < high {
      let mid = calc.ceil((low + high) / 2)
      if fits(prefix(mid)) { low = mid } else { high = mid - 1 }
    }
    if low > 0 { return prefix(low) }
    if count > 1 and suffix != "" {
      // The last line can hold at most the marker. Keep preceding lines.
      let previous = shorten(s, true, count - 1, suffix: "")
      return text(previous) + linebreak() + line(if single(suffix) { suffix } else { "" })
    }
    if single(suffix) { suffix } else { "" }
  }
  if nowrap or limit == 1 {
    let lines = value.split("\\n")
    let count = if limit == none { lines.len() } else { calc.min(limit, lines.len()) }
    range(count).map(i => box(text(shorten(lines.at(i), i + 1 == count and count < lines.len(), 1)))).join(linebreak())
  } else {
    // Split only words that overflow before adding the marker. Keep each
    // fragment in one shaped run so tracking survives emergency breaks.
    let wrap(s) = {
      if (words-fit and width == cap) or not overwide(text(s)) { return s }
      s.replace(regex("[^ ]+"), m => {
        if single(m.text) { return m.text }
        let parts = ()
        let run = ""
        for c in m.text.clusters() {
          if not single(run + c) {
            if run != "" { parts.push(run) }
            if limit != none and parts.len() >= limit { return parts.join("\\n") + "\\n" + c }
            if not single(c) {
              if marker == none { panic("${textOverflow}") }
              parts.push(if single(marker) { marker } else { "" })
              run = ""
              continue
            }
            run = ""
          }
          run += c
        }
        if run != "" { parts.push(run) }
        parts.join("\\n")
      })
    }
    let lines = if value.contains("\\n") { value.split("\\n").map(wrap).join("\\n") } else { wrap(value) }
    if not lines.contains("\\n") {
      return text(if limit == none { lines } else { shorten(lines, false, limit) })
    }
    let output = ()
    let paragraphs = lines.split("\\n")
    for (i, part) in paragraphs.enumerate() {
      if limit != none {
        let used = 1 + calc.max(0, calc.round((measure(text(part), width: width).height - first) / advance))
        if used >= limit {
          let last = shorten(part, i + 1 < paragraphs.len(), limit)
          output.push(line(last))
          break
        }
        limit -= used
      }
      output.push(line(part))
    }
    output.join(linebreak())
  }
})\n`;

export abstract class TypstDocument extends Document<Node> {
	protected explicitPageMargins?: number;
	get totalPageMargins() {
		if (
			this.nativeNodes &&
			((this.header && this.header.options.height === undefined) ||
				(this.footer && this.footer.options.height === undefined))
		)
			throw new Error(
				'Set explicit header and footer heights before reading contentHeight with native layout.',
			);
		return this.explicitPageMargins ?? super.totalPageMargins;
	}
	/** @internal Prepare geometry without generating source or measurement queries. */
	preparingDirect = false;
	#customLayout = false;
	/** @internal Resolve JavaScript labels against native destination pages. */
	readonly directLinks: {
		factory: LinkFactory;
		id: string;
		sample?: string;
		probe(label: string): string;
		resolve(label: string): void;
	}[] = [];
	/** @internal */
	usesTextLimit = false;
	/** @internal Nested and wrapped rows also emit markup during body probes. */
	measuringBody = false;
	protected readonly options: RendererOptions;
	protected placedHeader?: {
		node: Decoration;
		options: PointSettings<HeaderOptions, keyof HeaderOptions>;
	};
	protected placedFooter?: {
		node: Decoration;
		options: PointSettings<FooterOptions, keyof FooterOptions>;
	};
	protected placedEnd?: Node;
	protected assets = new Map<
		string,
		Promise<{ name: string; bytes: Uint8Array }>
	>();
	/** @internal */
	labels?: LabelBatch;
	protected assetId = 0;
	protected bundledFamilyOverridden = false;
	protected abstract get hasCustomFonts(): boolean;
	protected abstract get baseFamily(): string | undefined;
	protected styles: BundledStyles = 'none';
	protected diagnostics: RenderDiagnostics = { errors: [], warnings: [] };
	readonly fontSize: number;

	/** @internal */
	protected constructor(
		options: RendererOptions,
		GridLayout: typeof GridBase,
		remote?: typeof import('./remote-layout.ts'),
	) {
		super(
			{
				sourceOnly: !!remote,
				// Custom nodes may emit arbitrary Typst, including emphasis.
				onCustomNode: () => {
					this.#customLayout = true;
					this.requireStyle('both');
				},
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
		validateBackgroundImage(options.backgroundImage);
		this.remote = remote;
		this.options = options;
		this.fontSize = points(options.fontSize ?? DEFAULT_FONT_SIZE);
	}

	get lang() {
		return this.options.lang;
	}
	/** @internal */
	get usesLatinDirection() {
		const { lang } = this;
		return (
			!lang ||
			(/^[a-z]{2,3}$/i.test(lang) &&
				new Intl.Locale(lang).maximize().script === 'Latn')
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
	protected get placedHeaderGap() {
		return this.placedHeader
			? (this.placedHeader.options.marginBottom ?? DEFAULT_DECORATION_MARGIN)
			: 0;
	}
	protected get placedFooterGap() {
		return this.placedFooter
			? (this.placedFooter.options.marginTop ?? DEFAULT_DECORATION_MARGIN)
			: 0;
	}

	/** @internal */
	length(value: Length) {
		return `${points(value)}pt`;
	}
	/** @internal */
	get useBundledFonts() {
		return this.options.fontPreset !== 'none';
	}
	/** @internal */
	isBundledFont(family: string) {
		return (
			this.useBundledFonts &&
			!this.bundledFamilyOverridden &&
			family.toLowerCase() === bundledFontFamily.toLowerCase()
		);
	}
	/** @internal */
	paragraphFont(name?: string) {
		// Leading measures the paragraph's base H, independently of styled runs.
		const fontFamily = this.fontFamily(name);
		return {
			fontFamily,
			fontExpression: this.fontExpression,
			useBundledFonts: this.useBundledFonts,
			bundledBase: this.isBundledFont(fontFamily),
		};
	}
	protected requireStyle(style: Exclude<BundledStyles, 'none'>) {
		if (
			this.styles === style ||
			this.styles === 'both' ||
			!this.useBundledFonts
		)
			return;
		// Compiler font books are immutable. A later page or footer can introduce a new face.
		this.styles = this.styles === 'none' ? style : 'both';
		this.fontsChanged?.();
	}
	/** @internal */
	readonly fontExpression: (name: string) => string = quoted;
	/** @internal */
	abstract fontFamily(
		name?: string,
		face?: FontFaceOptions,
		warnings?: RenderDiagnostics['warnings'],
	): string;

	protected attach(layout: Node) {
		return layout.attach(this);
	}

	protected get textDefaults() {
		const font = this.baseFamily;
		const text = (
			name: string,
			bundled: boolean,
		) => `#let ${name}(family, size, fill, weight, style, justified, body, factor: ${this.lineHeight}) = [#set text(font: family, size: size, fill: fill, weight: weight, style: style)
${typstParagraphs('#body', 'justified', 'factor', bundled)}]\n`;
		return `#set text(${font !== undefined ? `font: ${this.fontExpression(font)}, ` : ''}${bundledEdges(this.lineHeight)}${this.lang ? `, ${typstLanguage(this.lang)}` : ''})
#set block(spacing: 0pt)
#let pdf-lib-final = false
#let pdf-lib-labels = ()
#let pdf-lib-title(target, value, wrap) = {
  let word(s) = link(target, box(s))
  if not wrap { return word(value) }
  for part in value.matches(regex("[^ \\t\\n]+|[ \\t]+|\\n")) {
    let s = part.text
    if s == "\\n" { linebreak() } else if s.trim() == "" { s } else { word(s) }
  }
}
${this.usesTextLimit ? limitText : ''}${this.useBundledFonts ? text('pdf-lib-text', true) : ''}${this.hasCustomFonts || !this.useBundledFonts ? text('pdf-lib-custom-text', false) : ''}`;
	}

	protected asset(source: string, complete?: Uint8Array) {
		return cachedResource(this.assets, source, async () => {
			const name = `assets/image-${this.assetId++}`;
			const bytes =
				complete ?? (await loadImageBytes(source, undefined, this.downloads));
			// SVG text can inherit italic styling from CSS, independent of node settings.
			if (
				bytes[0] !== 0x89 &&
				bytes[0] !== 0xff &&
				/<(?:[\w.-]+:)?text\b/.test(new TextDecoder().decode(bytes))
			)
				this.requireStyle('both');
			return { name, bytes };
		});
	}

	/** @internal Load fixed-size artwork without requiring intrinsic dimensions. */
	async preloadImage(source: string) {
		await this.asset(source);
	}

	async getSvgDimensions(
		source: string,
	): Promise<{ width: number; height: number }> {
		const { bytes } = await this.asset(svgSource(source));
		return svgDimensions(new TextDecoder().decode(bytes));
	}

	async getImageDimensions(
		source: string,
	): Promise<{ width: number; height: number }> {
		const { bytes } = await this.asset(source);
		return imageDimensions(bytes);
	}

	/** @internal Background sizing is deferred to paint and never affects layout. */
	async backgroundDimensions(source: string) {
		const { width, height } = await this.getImageDimensions(source);
		return { width: `${width}pt`, ratio: String(width / height) };
	}

	/** @internal */
	async image(
		source: string,
		width: string,
		height: string,
		fit = 'stretch',
		alt?: string,
	) {
		const name = await this.imagePath(source);
		const image = `#image(${quoted(name)}, width: ${width}, height: ${height}, fit: ${quoted(fit)}${typstImageAlt(alt)})`;
		this.validateAlt(alt);
		if (this.options.pdfStandard === 'ua-1' && alt === '')
			return `#pdf.artifact[${image}]`;
		return image;
	}
	/** @internal */
	validateAlt(alt?: string) {
		if (this.options.pdfStandard === 'ua-1' && alt && !alt.trim())
			throw new Error(
				'PDF/UA-1: provide meaningful alt text or use alt: "" for a decorative image.',
			);
	}

	async imagePath(source: string) {
		return (await this.asset(source)).name;
	}

	#ignoredBodyNodes = new WeakSet<Node>();
	protected nativeEmptyNodes = new WeakSet<Node>();
	protected inspect(
		node: Node,
		path: string,
		mode: 'flow' | 'page' | 'decoration' = 'decoration',
		layoutPath = path,
	): ReturnType<typeof inspectLayout<Node>> {
		const entries = inspectLayout(
			node,
			path,
			mode === 'flow',
			{ Column, Page, PageBreak },
			this.diagnostics,
			this,
			mode === 'page',
			layoutPath,
		);
		if (this.nativeNodes)
			for (const { node, path } of entries) {
				const { width, flexGrow } = node.settings;
				if (
					typeof width === 'number' &&
					width >= 0 &&
					!flexGrow &&
					width < node.insets.left + node.insets.right &&
					!(node instanceof GridBase)
				)
					this.diagnostics.errors.push({
						code: 'invalid-geometry',
						path,
						message:
							'The box width must accommodate its horizontal padding and borders.',
					});
			}
		return entries;
	}

	/** @internal Used for native content without JavaScript height metrics. */
	isNativeEmpty(node: Node) {
		return this.nativeEmptyNodes.has(node);
	}
	protected omitEmptyBodyNode(node: Node): boolean {
		if (!node.emptyFlowBox) return false;
		if (!this.#ignoredBodyNodes.has(node)) {
			this.#ignoredBodyNodes.add(node);
			this.diagnostics.warnings.push({
				code: 'empty-body-node',
				message: `Skipping zero-height body node (${node.constructor.name}).`,
			});
		}
		return true;
	}

	protected checkDirectLayout?(
		layout: Section['layout'],
		items: Map<Node, DirectItem>,
		height: number,
	): Promise<void>;

	protected directHeights?(
		requests: [number, DirectItem[]][],
	): Promise<Float64Array>;

	async #exportNodes(sections: Section[], firstFooter?: AuthoredNode) {
		if (this.#customLayout)
			throw new Error('Custom nodes require the Typst source renderer.');
		const { title, author, lang, pdfStandard, backgroundColor } = this.options;
		const { marginLeft, marginTop, marginRight, marginBottom } = this.margins;
		const fixed = sections.every((section) => section.explicit);
		const pages = [];
		for (const [index, section] of sections.entries()) {
			const { size, explicit, nodes } = section;
			this.activePageSize = size;
			const slot = async (
				name: 'header' | 'footer',
				decoration: Decoration,
				height: number | undefined,
				gap: number,
			) => {
				if (typeof decoration === 'function' && !fixed)
					throw new Error(
						`Use Ref.page() and Ref.pages() for a flowing ${name} in single-pass rendering.`,
					);
				const node =
					typeof decoration === 'function'
						? decoration({ pageNumber: index + 1, totalPages: sections.length })
						: decoration;
				const choices = [node];
				if (name === 'footer' && firstFooter) {
					const first = this.placeDecoration(firstFooter, true);
					if (typeof first === 'function')
						throw new Error('Expected a static first footer.');
					choices.unshift(first);
				}
				for (const choice of choices) this.inspect(choice, name);
				return {
					height,
					gap,
					nodes: await Promise.all(
						choices.map((choice) => exportNode(this, choice)),
					),
				};
			};
			const head = this.placedHeader,
				foot = this.placedFooter;
			const header =
				head &&
				(await slot(
					'header',
					head.node,
					head.options.height,
					this.placedHeaderGap,
				));
			const footer =
				foot &&
				(await slot(
					'footer',
					foot.node,
					foot.options.height,
					this.placedFooterGap,
				));
			const margins =
				marginTop +
				marginBottom +
				(header?.height ?? 0) +
				(footer?.height ?? 0) +
				this.placedHeaderGap +
				this.placedFooterGap;
			checkPageBody(
				this.contentWidth,
				this.pageHeight - margins,
				`section[${index}]`,
				this.diagnostics.errors,
			);
			if (this.diagnostics.errors.length) return null;
			const body = await Promise.all(
				nodes.map((node) => exportNode(this, node)),
			);
			const end =
				index === sections.length - 1 && this.placedEnd
					? await exportNode(this, this.placedEnd)
					: undefined;
			pages.push({ size, explicit, header, footer, body, end });
		}
		this.validateNativeTitles();
		const direct = JSON.stringify({
			sections: pages,
			margins: [marginLeft, marginTop, marginRight, marginBottom],
			fill: rgba(backgroundColor ?? '#fff'),
			background: await directBackground(this.options, this),
			title,
			author,
			lang,
			ua: pdfStandard === 'ua-1',
		});
		return { direct, serialize: undefined };
	}

	async #direct(
		sections: Section[],
		headerHeights: DecorationHeights,
		footerHeights: DecorationHeights,
		firstFooter?: AuthoredNode,
	) {
		this.directLinks.length = 0;
		if (this.#customLayout) return;
		const { title, author, lang, pdfStandard, backgroundColor } = this.options;
		const { marginLeft, marginTop, marginRight, marginBottom } = this.margins;
		const pages = [];
		const fixed = sections.every((section) => section.explicit);
		const slots = new Map<
			string,
			{ items: object[]; height: number | undefined; gap: number }
		>();
		const updates: ((sizes: number[]) => Promise<void>)[] = [];
		// Independent pages share a batch. Flush before a factory can read the
		// reserved space, and again after callbacks replace provisional slots.
		const requests: [number, DirectItem[]][] = [];
		const checks: ((height: number) => void)[] = [];
		const enqueue = (item: DirectItem, check: (height: number) => void) => {
			requests.push([this.contentWidth, [item]]);
			checks.push(check);
		};
		const flush = async () => {
			if (!requests.length || !this.directHeights) return;
			const sizes = await this.directHeights(requests);
			for (const [i, check] of checks.entries()) check(sizes[2 * i + 1]);
			requests.length = checks.length = 0;
		};
		const simple = (node: Node) =>
			node instanceof Text &&
			node.fixedHeight < 0 &&
			node.settings.maxWidth === undefined &&
			!node.settings.backgroundImage &&
			!node.settings.href &&
			!node.settings.pageParts &&
			node.settings.writingMode === 'horizontal-tb';
		// Only factories and dependent layouts need to know the reserved
		// height before rendering. Rust measures explicit sheets in any case.
		const nativeSheets =
			fixed &&
			sections.every(
				({ factory, nodes }) =>
					!factory && nodes.length === 1 && simple(nodes[0]),
			);
		const decorations = [];
		for (const [index, section] of sections.entries()) {
			const { size } = section;
			this.activePageSize = size;
			const slot = async (
				decoration: Decoration,
				height: number | undefined,
				gap: number,
				name: string,
			) => {
				const items: object[] = [];
				const heights = name === 'header' ? headerHeights : footerHeights;
				const key = size.join(',');
				const cacheKey = `${name}:${key}`;
				const cached = slots.get(cacheKey);
				if (cached) return cached;
				const result = { items, height, gap };
				let laidOutHeight: number | undefined;
				const append = async (node: Node, page?: number, sample = false) => {
					const path = page ? `${name}[${page}]` : name;
					const previousErrors = this.diagnostics.errors.length;
					const entries = this.inspect(node, path);
					if (sample) {
						for (const entry of entries) entry.node.measurementOnly = true;
						await node.prepareForRender();
					}
					const placements = new Map<Node, DirectItem>();
					const flow = await directFlow(this, [node], false, placements);
					if (flow?.length !== 1) return false;
					if (this.checkDirectLayout && !simple(node))
						await this.checkDirectLayout(entries, placements, Infinity);
					else
						checkWidths(
							entries,
							this.contentWidth,
							Row,
							this.diagnostics.errors,
							(child) =>
								child.settings.width === 'fit-content' ? 0 : child.width,
						);
					if (
						this.directHeights &&
						(!nativeSheets || height !== undefined) &&
						this.diagnostics.errors.length === previousErrors
					) {
						const reserve = (measured: number) => {
							if (height !== undefined && measured > height + 0.01)
								this.diagnostics.errors.push({
									code: 'vertical-overflow',
									path,
									message: `${path} needs ${measured.toFixed(2)} pt; reserved height is ${height.toFixed(2)} pt.`,
								});
							if (sample) heights.sample(key, measured);
							else if (height === undefined && page)
								heights.reserve(key, page, measured, laidOutHeight);
							result.height = height ?? (page ? heights.get(key) : measured);
						};
						if (node instanceof Image) reserve(node.height);
						else enqueue(flow[0], reserve);
					}
					items.push(flow[0]);
					return true;
				};
				if (firstFooter && name === 'footer') {
					const first = this.placeDecoration(firstFooter, true);
					if (typeof first === 'function') return;
					if (!(await append(first))) return;
				}
				if (typeof decoration === 'function') {
					const at = (
						pageNumber: number,
						totalPages: number,
						sample = false,
					) => {
						const node = decoration({ pageNumber, totalPages });
						return append(node, pageNumber, sample);
					};
					if (!fixed && (height !== undefined || !heights.canSample)) {
						result.height = height ?? heights.get(key);
					} else if (!(await at(index + 1, sections.length, !fixed))) return;
					if (!fixed) {
						items.splice(0, items.length, { body: { column: [] } });
						updates.push(async (sizes) => {
							laidOutHeight = result.height;
							const count = sizes.length / 2;
							this.activePageSize = size;
							items.length = 0;
							for (let page = 1; page <= count; page++) {
								if (
									size.some(
										(value, i) =>
											Math.abs(value - sizes[2 * (page - 1) + i]) > 0.001,
									)
								) {
									items.push({ body: { column: [] } });
									continue;
								}
								if (!(await at(page, count)))
									throw new Error(`Unsupported ${name} on page ${page}`);
							}
						});
					}
				} else if (!(await append(decoration))) return;
				if (!fixed || typeof decoration !== 'function')
					slots.set(cacheKey, result);
				return result;
			};
			const head = this.placedHeader,
				foot = this.placedFooter;
			const header =
				head &&
				(await slot(
					head.node,
					head.options.height,
					this.placedHeaderGap,
					'header',
				));
			const footer =
				foot &&
				(await slot(
					foot.node,
					foot.options.height,
					this.placedFooterGap,
					'footer',
				));
			if ((head && !header) || (foot && !footer)) return;
			decorations.push({ header, footer });
		}
		await flush();
		// Resolve the tallest slot per page size before factories read contentHeight.
		for (const [index, section] of sections.entries()) {
			const { size, explicit, nodes } = section;
			this.activePageSize = size;
			const { header, footer } = decorations[index];
			const key = size.join(',');
			if (fixed && header && headerHeights.get(key))
				header.height = headerHeights.get(key);
			if (fixed && footer && footerHeights.get(key))
				footer.height = footerHeights.get(key);
			const margins =
				marginTop +
				marginBottom +
				(header?.height ?? 0) +
				(footer?.height ?? 0) +
				this.placedHeaderGap +
				this.placedFooterGap;
			const available = this.pageHeight - margins;
			if (section.factory) {
				this.explicitPageMargins = margins;
				try {
					nodes.push(await section.factory());
					section.factory = undefined;
				} finally {
					this.explicitPageMargins = undefined;
				}
				section.layout = this.inspect(
					nodes[0],
					`pageFactory[${index}]`,
					'page',
					`explicitPage[${index + 1}]`,
				);
			}
			const last = index === sections.length - 1;
			const closing =
				last && this.placedEnd
					? (await directFlow(this, [this.placedEnd]))?.[0]
					: undefined;
			if (last && this.placedEnd && !closing) return;
			const items = this.checkDirectLayout
				? new Map<Node, DirectItem>()
				: undefined;
			const linkStart = this.directLinks.length;
			let body = await directFlow(this, nodes, last && !closing, items);
			if (!body) return;
			checkPageBody(
				this.contentWidth,
				available,
				`section[${index}]`,
				this.diagnostics.errors,
			);
			if (items && available > 0) {
				if (
					explicit &&
					this.directHeights &&
					section.layout.length === 1 &&
					body.length === 1 &&
					simple(nodes[0])
				) {
					checkWidths(
						section.layout,
						this.contentWidth,
						Row,
						this.diagnostics.errors,
						(node) => (node.settings.width === 'fit-content' ? 0 : node.width),
					);
				} else await this.checkDirectLayout?.(section.layout, items, available);
			}
			for (const node of nodes) {
				if (!node.hasFlowBreak) this.omitEmptyBodyNode(node);
				for (const child of node.bodyDescendants)
					if (!child.hasFlowBreak) this.omitEmptyBodyNode(child);
			}
			if (
				items &&
				nodes.some(
					(node) => items.has(node) && node.emptyFlowBox && !node.hasFlowBreak,
				)
			) {
				this.directLinks.length = linkStart;
				body = await directFlow(
					this,
					nodes.filter((node) => !node.emptyFlowBox || node.hasFlowBreak),
					last && !closing,
				);
				if (!body) return;
			}
			if (!explicit && !body.length && !closing && sections.length > 1)
				continue;
			pages.push({ size, explicit, placed: body, header, footer, closing });
		}
		await flush();
		const document = {
			sections: pages,
			margins: [marginLeft, marginTop, marginRight, marginBottom],
			fill: rgba(backgroundColor ?? '#fff'),
			background: await directBackground(this.options, this),
			title,
			author,
			lang,
			ua: pdfStandard === 'ua-1',
		};
		const bodyLinks = this.directLinks.length;
		const update = async (sizes: number[]) => {
			this.preparingDirect = true;
			try {
				this.directLinks.length = bodyLinks;
				for (const refresh of updates) await refresh(sizes);
				await flush();
				return JSON.stringify(document);
			} finally {
				this.preparingDirect = false;
				this.activePageSize = this.pageSize;
			}
		};
		return {
			direct: JSON.stringify(document),
			serialize: () => JSON.stringify(document),
			update: updates.length ? update : undefined,
		};
	}

	protected async prepare(
		headerHeights: DecorationHeights,
		footerHeights: DecorationHeights,
		firstFooter?: AuthoredNode,
	) {
		const { pdfStandard, title, lang, author } = this.options;
		if (pdfStandard === 'ua-1' && (!title?.trim() || !lang?.trim()))
			throw new Error('PDF/UA-1 requires a non-empty title and language.');
		const { entries, closing } = await this.placeBody(
			headerHeights,
			footerHeights,
		);
		if (this.header)
			this.placedHeader = {
				node: this.placeDecoration(this.header.node, true),
				options: pointSettings(this.header.options, 'height', 'marginBottom'),
			};
		if (this.footer)
			this.placedFooter = {
				node: this.placeDecoration(this.footer.node, true),
				options: pointSettings(this.footer.options, 'height', 'marginTop'),
			};
		this.placedEnd = closing;
		this.#ignoredBodyNodes = new WeakSet();
		this.nativeEmptyNodes = new WeakSet();
		checkGeometry(
			{
				...this.margins,
				fontSize: this.fontSize,
				lineHeight: this.lineHeight,
				headerHeight: this.placedHeader?.options.height,
				footerHeight: this.placedFooter?.options.height,
				headerGap: this.placedHeaderGap,
				footerGap: this.placedFooterGap,
			},
			'renderer',
			this.diagnostics.errors,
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
				const tree = this.inspect(entry, `body[${i}]`, 'flow', path);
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
				page.layout = this.inspect(
					entry.content,
					`explicitPage[${i + 1}]`,
					'page',
					`explicitPage[${sections.length}]`,
				);
			}
		}
		if (flow.nodes.length || !sections.length || this.placedEnd)
			sections.push(flow);
		if (this.placedEnd) this.inspect(this.placedEnd, 'endOfDocument');
		if (this.diagnostics.errors.length) return null;
		if (this.options.direct) {
			this.preparingDirect = true;
			try {
				if (this.nativeNodes)
					return await this.#exportNodes(sections, firstFooter);
				const direct = await this.#direct(
					sections,
					headerHeights,
					footerHeights,
					firstFooter,
				);
				if (this.diagnostics.errors.length) return null;
				if (direct) return direct;
			} finally {
				this.preparingDirect = false;
				this.activePageSize = this.pageSize;
			}
		}
		if (this.placedHeader?.node instanceof Node)
			this.inspect(this.placedHeader.node, 'header');
		if (this.placedFooter?.node instanceof Node)
			this.inspect(this.placedFooter.node, 'footer');
		if (this.diagnostics.errors.length) return null;
		const background = await backgroundLayer(this, this.options);

		const metadata = [
			title === undefined ? '' : `title: text(${quoted(title)})`,
			author === undefined ? '' : `author: ${quoted(author)}`,
		].filter(Boolean);
		const documentSettings = metadata.length
			? `#set document(${metadata.join(', ')})\n`
			: '';
		return { sections, background, documentSettings, pdfStandard, flow };
	}

	protected async body(nodes: Node[], explicit: boolean, isLast: boolean) {
		const flow = nodes.filter(
			(node) =>
				!this.omitEmptyBodyNode(node) || (!explicit && node.hasFlowBreak),
		);
		let body = '';
		let lastIndex = flow.length - 1;
		while (
			flow[lastIndex]?.emptyFlowBox ||
			flow[lastIndex] instanceof PageBreak
		)
			lastIndex--;
		for (const [i, node] of flow.entries()) {
			const last = isLast && i === lastIndex && !this.placedEnd;
			const gap = flowGap(node, flow[i - 1]);
			// A standalone full-width column already has the page as its box.
			if (
				!explicit &&
				!this.placedEnd &&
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
		return body;
	}
	protected async closing(node: Node) {
		return `\n#place(bottom, float: true, clearance: 0pt)[#align(top + left)[${await node.toTypst()}]]`;
	}
	protected fontsChanged?(): void;
	/** @internal */
	readonly remote?: typeof import('./remote-layout.ts');
	/** @internal */
	abstract prepareColumn(column: Column, children: Node[]): Promise<void>;
	/** @internal */
	abstract prepareRow(row: Row): Promise<void>;
	/** @internal */
	placeNode?(node: Node, x: number, y: number, last: boolean): Promise<void>;
	/** @internal */
	registerLink?(factory: LinkFactory, id: string, node: Text): number;
}
