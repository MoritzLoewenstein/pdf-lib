import { validateBackgroundImage } from '../shared/background.ts';
import type { LinkFactory } from '../shared/contents.ts';
import { type DecorationHeights, Document } from '../shared/document.ts';
import { cachedResource } from '../shared/download.ts';
import { bundledFontFamily } from '../shared/font-preset.ts';
import { loadImageBytes, rasterInfo } from '../shared/image-source.ts';
import {
	checkGeometry,
	inspectLayout,
	type RenderDiagnostics,
} from '../shared/layout-diagnostics.ts';
import {
	type Length,
	type PointSettings,
	pointSettings,
	points,
} from '../shared/length.ts';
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
import { directFlow, rgba } from './direct.ts';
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
import type { GridBase } from './table.ts';

export interface RendererOptions
	extends SharedRendererOptions,
		Pick<TypstRendererOptions, 'wasmUrl'> {
	/** Export PDF/UA-1 with Typst's accessibility checks. Requires title and language. */
	pdfStandard?: 'ua-1';
	/** Experimental: lay out simple text flows directly. Other documents use the source compiler. */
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
				onCustomNode: () => this.requireStyle('both'),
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
		if (this.options.pdfStandard === 'ua-1') {
			if (alt === '') return `#pdf.artifact[${image}]`;
			if (typeof alt === 'string' && !alt.trim())
				throw new Error(
					'PDF/UA-1: provide meaningful alt text or use alt: "" for a decorative image.',
				);
		}
		return image;
	}

	protected async imagePath(source: string) {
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
		return inspectLayout(
			node,
			path,
			mode === 'flow',
			{ Column, Page, PageBreak },
			this.diagnostics,
			this,
			mode === 'page',
			layoutPath,
		);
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

	protected async prepare(
		headerHeights: DecorationHeights,
		footerHeights: DecorationHeights,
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
		if (this.placedHeader?.node instanceof Node)
			this.inspect(this.placedHeader.node, 'header');
		if (this.placedFooter?.node instanceof Node)
			this.inspect(this.placedFooter.node, 'footer');
		if (this.placedEnd) this.inspect(this.placedEnd, 'endOfDocument');
		if (this.diagnostics.errors.length) return null;
		if (
			this.options.direct &&
			!pdfStandard &&
			!lang &&
			!this.options.backgroundImage &&
			!this.placedHeader &&
			!this.placedFooter &&
			!closing &&
			!this.hasCustomFonts &&
			this.useBundledFonts &&
			sections.length === 1 &&
			sections[0] === flow &&
			this.contentWidth > 0 &&
			this.contentHeight > 0
		) {
			const body = directFlow(flow.nodes, this.lineHeight, this.contentHeight);
			if (body) {
				const { marginLeft, marginTop, marginRight, marginBottom } =
					this.margins;
				return {
					direct: JSON.stringify({
						size: flow.size,
						margins: [marginLeft, marginTop, marginRight, marginBottom],
						fill: rgba(this.options.backgroundColor ?? '#fff'),
						title,
						author,
						body,
					}),
				};
			}
		}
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
