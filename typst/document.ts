import { validateBackgroundImage } from '../shared/background.ts';
import { type DecorationHeights, Document } from '../shared/document.ts';
import { cachedResource } from '../shared/download.ts';
import { bundledFontFamily } from '../shared/font-preset.ts';
import { loadImageBytes, rasterInfo } from '../shared/image-source.ts';
import {
	checkGeometry,
	checkPageBody,
	inspectLayout,
	type RenderDiagnostics,
} from '../shared/layout-diagnostics.ts';
import { type PointSettings, pointSettings, points } from '../shared/length.ts';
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
import type { BundledStyles } from './compiler.ts';
import { rgba } from './direct.ts';
import { directBackground } from './direct-image.ts';
import { exportNode } from './export-nodes.ts';
import {
	Column,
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

export interface RendererOptions extends SharedRendererOptions {
	wasmUrl?: string | URL;
	/** Export PDF/UA-1 with Typst's accessibility checks. Requires title and language. */
	pdfStandard?: 'ua-1';
}
type Decoration = Node | ((context: PageRenderContext) => Node);
type Section = {
	size: PageDimensions;
	explicit: boolean;
	nodes: Node[];
};

export function imageDimensions(bytes: Uint8Array) {
	const { format, width, height } = rasterInfo(bytes);
	if (!['JPEG', 'PNG', 'WEBP', 'GIF'].includes(format))
		throw new Error(`Unsupported Typst image format: ${format}.`);
	return { width, height };
}

export abstract class TypstDocument extends Document<Node> {
	protected override get nativeNodes() {
		return true;
	}
	get totalPageMargins() {
		if (
			(this.header && this.header.options.height === undefined) ||
			(this.footer && this.footer.options.height === undefined)
		)
			throw new Error(
				'Set explicit header and footer heights before reading contentHeight with native layout.',
			);
		return super.totalPageMargins;
	}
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
	protected assetId = 0;
	protected bundledFamilyOverridden = false;
	protected styles: BundledStyles = 'none';
	protected diagnostics: RenderDiagnostics = { errors: [], warnings: [] };
	readonly fontSize: number;

	/** @internal */
	protected constructor(options: RendererOptions) {
		super(
			{
				Node,
				Column,
				Row,
				Page,
				PageBreak,
				Text,
				Image,
				Svg,
				RichTextFlow,
				GridLayout: GridBase,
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
		this.options = options;
		this.fontSize = points(options.fontSize ?? DEFAULT_FONT_SIZE);
	}

	get lang() {
		return this.options.lang;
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
	protected requireStyle(style: Exclude<BundledStyles, 'none'>) {
		if (
			this.styles === style ||
			this.styles === 'both' ||
			!this.useBundledFonts
		)
			return;
		// Compiler font books are immutable. A later page or footer can introduce a new face.
		this.styles = this.styles === 'none' ? style : 'both';
	}
	/** @internal */
	abstract fontFamily(
		name?: string,
		face?: FontFaceOptions,
		warnings?: RenderDiagnostics['warnings'],
	): string;

	protected attach(layout: Node) {
		return layout.attach(this);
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
	validateAlt(alt?: string) {
		if (this.options.pdfStandard === 'ua-1' && alt && !alt.trim())
			throw new Error(
				'PDF/UA-1: provide meaningful alt text or use alt: "" for a decorative image.',
			);
	}

	async imagePath(source: string) {
		return (await this.asset(source)).name;
	}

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

	async #exportNodes(sections: Section[], firstFooter?: AuthoredNode) {
		const { title, author, lang, pdfStandard, backgroundColor } = this.options;
		const { marginLeft, marginTop, marginRight, marginBottom } = this.margins;
		const slot = async (
			name: 'header' | 'footer',
			decoration: typeof this.placedHeader | typeof this.placedFooter,
			gap: number,
		) => {
			if (!decoration) return;
			const choices = [decoration.node];
			if (name === 'footer' && firstFooter)
				choices.unshift(this.placeDecoration(firstFooter, true));
			const nodes = [];
			for (const choice of choices) {
				if (typeof choice === 'function')
					throw new Error(`Use inline page references in the Typst ${name}.`);
				this.inspect(choice, name);
				if (this.diagnostics.errors.length) return;
				nodes.push(await exportNode(this, choice));
			}
			return { height: decoration.options.height, gap, nodes };
		};
		const header = await slot(
			'header',
			this.placedHeader,
			this.placedHeaderGap,
		);
		const footer = await slot(
			'footer',
			this.placedFooter,
			this.placedFooterGap,
		);
		if (this.diagnostics.errors.length) return null;
		this.validateNativeTitles();
		const margins =
			marginTop +
			marginBottom +
			(header?.height ?? 0) +
			(footer?.height ?? 0) +
			this.placedHeaderGap +
			this.placedFooterGap;
		const pages = [];
		for (const [index, section] of sections.entries()) {
			const { size, explicit, nodes } = section;
			this.activePageSize = size;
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
		return JSON.stringify({
			sections: pages,
			margins: [marginLeft, marginTop, marginRight, marginBottom],
			fill: rgba(backgroundColor ?? '#fff'),
			background: await directBackground(this.options, this),
			title,
			author,
			lang,
			ua: pdfStandard === 'ua-1',
		});
	}

	protected async prepare(
		headerHeights: DecorationHeights,
		footerHeights: DecorationHeights,
		firstFooter?: AuthoredNode,
	) {
		const { pdfStandard, title, lang } = this.options;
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
		});
		let flow = newFlow();
		for (const [i, entry] of entries.entries()) {
			if (entry instanceof Node) {
				const path = `body[${sections.length}][${flow.nodes.length}]`;
				flow.nodes.push(entry);
				this.inspect(entry, `body[${i}]`, 'flow', path);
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
			};
			sections.push(page);
			if (typeof entry.content === 'function')
				throw new TypeError('Expected a page node.');
			else {
				page.nodes.push(entry.content);
				this.inspect(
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
		try {
			return await this.#exportNodes(sections, firstFooter);
		} finally {
			this.activePageSize = this.pageSize;
		}
	}
}
