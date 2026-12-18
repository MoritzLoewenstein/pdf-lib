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
	type EndOfDocumentBackground,
	type FontFaceOptions,
	type FooterOptions,
	type HeaderOptions,
} from '../shared/types.ts';
import type { BundledStyles, TypstRendererOptions } from './compiler.ts';
import type { LabelBatch } from './computations.ts';
import {
	bundledEdges,
	quoted,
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
import type { GridBase } from './table.ts';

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

export function imageDimensions(bytes: Uint8Array) {
	const { format, width, height } = rasterInfo(bytes);
	if (!['JPEG', 'PNG', 'WEBP', 'GIF'].includes(format))
		throw new Error(`Unsupported Typst image format: ${format}.`);
	return { width, height };
}

export abstract class TypstDocument extends Document<Node> {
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
	protected placedEnd?: { node: Node; background?: EndOfDocumentBackground };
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
${this.useBundledFonts ? text('pdf-lib-text', true) : ''}${this.hasCustomFonts || !this.useBundledFonts ? text('pdf-lib-custom-text', false) : ''}`;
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
		if (closing)
			this.placedEnd = {
				node: closing,
				background: this.end?.background,
			};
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
		if (this.placedEnd) this.inspect(this.placedEnd.node, 'endOfDocument');
		if (this.diagnostics.errors.length) return null;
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
	protected async closing(closing: {
		node: Node;
		background?: EndOfDocumentBackground;
	}) {
		const end = await closing.node.toTypst();
		const decorated = closing.background
			? await new Node({
					width: this.contentWidth,
					...closing.background,
				})
					.attach(this)
					.toTypst(false, false, end)
			: end;
		return `\n#place(bottom, float: true, clearance: 0pt)[#align(top + left)[${decorated}]]`;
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
