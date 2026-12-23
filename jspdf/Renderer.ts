import { jsPDF } from '@moritzloewenstein/jspdf';
import { bmp } from '@moritzloewenstein/jspdf/bmp';
import { flate } from '@moritzloewenstein/jspdf/compression';
import { gif } from '@moritzloewenstein/jspdf/gif';
import { png } from '@moritzloewenstein/jspdf/png';
import { webp } from '@moritzloewenstein/jspdf/webp';
import {
	backgroundGrid,
	backgroundPlacement,
	type NormalizedBackground,
	normalizeBackground,
	validateBackgroundImage,
} from '../shared/background.ts';
import {
	type DecorationHeights,
	Document,
	type MeasureOptions,
	measureNode,
} from '../shared/document.ts';
import { cachedResource } from '../shared/download.ts';
import type { FontPreset } from '../shared/font-assets.ts';
import {
	bundledFontFamily,
	defaultFontPreset,
	staticFontFaces,
} from '../shared/font-assets.ts';
import { FontFamilies, fontFace } from '../shared/font-face.ts';
import type { Headings } from '../shared/headings.ts';
import { loadImageBytes, rasterInfo } from '../shared/image-source.ts';
import {
	asUint8Array,
	checkGeometry,
	checkHeight,
	checkPageBody,
	checkWidths,
	heightLimits,
	inspectLayout,
	type RenderDiagnostics,
	type RenderResult,
	recordRenderFailure,
} from '../shared/layout-diagnostics.ts';
import { points } from '../shared/length.ts';
import type { Node as AuthoredNode } from '../shared/nodes.ts';
import type { PageDimensions } from '../shared/page-size.ts';
import type { PageRenderContext, RendererOptions } from '../shared/renderer.ts';
import { svgDimensions, svgSource } from '../shared/svg.ts';
import {
	type AutoLinkBehavior,
	DEFAULT_DECORATION_MARGIN,
	DEFAULT_FONT_SIZE,
	type FontFaceOptions,
} from '../shared/types.ts';
import { convertColor } from '../shared/util.ts';
import { Column } from './Column.ts';
import { RichTextFlow } from './Delta.ts';
import { Image as ImageLayout } from './Image.ts';
import { Navigation } from './Navigation.ts';
import { Node, setOpacity } from './Node.ts';
import { Page } from './Page.ts';
import { PageBreak } from './PageBreak.ts';
import { Row } from './Row.ts';
import { Svg } from './Svg.ts';
import { GridLayout } from './Table.ts';
import { Text } from './Text.ts';

export type { RendererOptions };

type HeaderFooterNodeFactory = (context: PageRenderContext) => Node;
type PageContent = Node | (() => Node | Promise<Node>);
type ExplicitPage = {
	content: PageContent;
	size: PageDimensions;
};

type RasterImage = ReturnType<typeof rasterInfo> & {
	bytes: Uint8Array;
	patterns?: Map<string, string>;
};

/**
 * @class Renderer
 */
export class Renderer extends Document<Node> {
	/** @internal */
	readonly navigation = new Navigation();
	#headerHeight = 0;
	#headerMargin = 0;
	#headerHeightExplicit = false;
	#headerNode: Node | null = null;
	#headerNodeFactory: HeaderFooterNodeFactory | null = null;
	#footerHeight = 0;
	#footerMargin = 0;
	#footerHeightExplicit = false;
	#footerNode: Node | null = null;
	#footerNodeFactory: HeaderFooterNodeFactory | null = null;

	#endOfDocumentNode: Node | null = null;
	#backgroundColor: ReturnType<typeof convertColor>;
	#backgroundImage: string | null;
	#background: NormalizedBackground;

	#rasters = new Map<string, Promise<RasterImage>>();
	#patternCount = 0;
	#svgPromises = new Map<string, Promise<string>>();
	#fontPreset: FontPreset;
	doc: jsPDF;
	#families = new FontFamilies();
	/** @internal */
	standardFonts?: typeof import('@depup/pdf-lib__standard-fonts');
	/** @internal */
	async prepareStandardFonts(family: string) {
		if (/^(helvetica|times|courier|symbol|zapfdingbats)$/i.test(family)) {
			this.standardFonts = await import('@depup/pdf-lib__standard-fonts');
		}
	}
	/** @internal */
	get useBundledFonts() {
		return this.#fontPreset !== 'none';
	}
	get defaultFont() {
		return this.useBundledFonts
			? this.#families.defaultName({})
			: this.#families.requireFamily(undefined, {});
	}
	/** @internal */
	hasFontFamily(name: string) {
		if (this.useBundledFonts && name === bundledFontFamily) return true;
		const fonts = this.doc.getFontList();
		return (
			Object.hasOwn(fonts, name) || Object.hasOwn(fonts, name.toLowerCase())
		);
	}
	/** @internal */
	fontFamily(
		name: string | undefined,
		face: FontFaceOptions,
		warnings?: RenderDiagnostics['warnings'],
	) {
		if (!this.useBundledFonts) {
			if (name) {
				const fonts = this.doc.getFontList();
				const style = fontFace(face);
				if (fonts[name]?.includes(style)) return name;
				if (fonts[name.toLowerCase()]?.includes(style))
					return name.toLowerCase();
			}
			return this.#families.requireFamily(name, face);
		}
		return name ?? this.#families.defaultName(face, warnings);
	}
	readonly fontSize: number;
	readonly lang?: string;
	readonly headings?: Headings;
	readonly autoLinkBehavior: AutoLinkBehavior;
	readonly orderedList?: RendererOptions['orderedList'];
	readonly unorderedList?: RendererOptions['unorderedList'];
	readonly gridCell?: RendererOptions['gridCell'];
	readonly tableCell?: RendererOptions['tableCell'];

	constructor({
		backgroundColor = [255, 255, 255],
		backgroundImage = null,
		fontSize = DEFAULT_FONT_SIZE,
		headings,
		autoLinkBehavior = 'linkUnstyled',
		orderedList,
		unorderedList,
		gridCell,
		tableCell,
		fontPreset = defaultFontPreset,
		title,
		author,
		lang,
		...pageOptions
	}: RendererOptions = {}) {
		super(
			{
				deferPage: (id, resolve) =>
					this.navigation.defer(this.doc, id, ({ pageNumber }) =>
						resolve({ pageNumber, totalPages: this.doc.getNumberOfPages() }),
					),
				Node,
				Column,
				Row,
				Page,
				PageBreak,
				Text,
				Image: ImageLayout,
				Svg,
				RichTextFlow,
				GridLayout,
			},
			{ ...pageOptions, orderedList, unorderedList },
		);
		if ('pdfStandard' in pageOptions && pageOptions.pdfStandard !== undefined)
			throw new TypeError('pdfStandard requires the Typst renderer.');
		this.fontSize = points(fontSize);
		this.lang = lang;
		this.headings = headings;
		this.autoLinkBehavior = autoLinkBehavior;
		this.orderedList = orderedList;
		this.unorderedList = unorderedList;
		this.gridCell = gridCell;
		this.tableCell = tableCell;
		this.#fontPreset = fontPreset;
		const [width, height] = this.pageSize;
		this.doc = new jsPDF({
			unit: 'pt',
			orientation: width > height ? 'landscape' : 'portrait',
			format: [width, height],
			putOnlyUsedFonts: true,
			compress: true,
			compression: flate,
			imageCodecs: [png, gif, bmp, webp],
		});
		this.doc.setProperties({ title, author });
		if (lang) this.doc.setLanguage(lang);
		this.#backgroundColor = convertColor(backgroundColor);
		validateBackgroundImage(backgroundImage);
		this.#backgroundImage = backgroundImage;
		this.#background = normalizeBackground(pageOptions);
	}

	/** @internal Register only the requested Source Sans 3 faces. */
	async prepareBundledFonts(
		styles: Iterable<ReturnType<typeof fontFace>>,
	): Promise<string | undefined> {
		if (this.#fontPreset === 'none') return;
		const faces = staticFontFaces[this.#fontPreset];
		await Promise.all(
			Array.from(styles, async (style) => {
				if (this.doc.getFontList()[bundledFontFamily]?.includes(style)) return;
				const { default: data } = await faces[style]();
				// Other nodes may have registered this face while the import was pending.
				if (this.doc.getFontList()[bundledFontFamily]?.includes(style)) return;
				this.doc.addFont(Uint8Array.fromBase64(data), bundledFontFamily, style);
			}),
		);
		return bundledFontFamily;
	}

	/** Register a static TrueType face using its metadata and an optional family alias. */
	async addFont(
		source: string | Uint8Array,
		options: { fontFamily?: string } = {},
	): Promise<void> {
		const face = await this.#families.load(source, options, this.downloads);
		if (face.variable) {
			throw new Error(
				'jsPDF does not support variable fonts. Use a static TrueType file for each weight and style, or use Typst.',
			);
		}
		this.doc.addFont(face.bytes, face.name, fontFace(face));
		this.#families.add(face);
	}

	#loadSvg(source: string): Promise<string> {
		source = svgSource(source);
		return cachedResource(this.#svgPromises, source, async () => {
			const bytes = await loadImageBytes(
				source,
				(status) => `Failed to load SVG (${status}): ${source}`,
				this.downloads,
			);
			return new TextDecoder().decode(bytes);
		});
	}

	async getSvgDimensions(
		source: string,
	): Promise<{ width: number; height: number }> {
		return svgDimensions(await this.#loadSvg(source));
	}

	/** @internal Render trusted SVG as vector PDF content, using browser SVG text measurement. */
	async renderSvg(
		source: string,
		x: number,
		y: number,
		width: number,
		height: number,
	): Promise<void> {
		if (typeof document === 'undefined' || typeof DOMParser === 'undefined') {
			throw new Error(
				'jsPDF Svg rendering requires a browser DOM. Use the Typst backend for SVG in Node.',
			);
		}
		const { addSvg } = await import('@moritzloewenstein/jspdf/svg');
		await addSvg(this.doc, await this.#loadSvg(source), {
			x,
			y,
			width,
			height,
		});
	}

	#loadRaster(url: string): Promise<RasterImage> {
		return cachedResource(this.#rasters, url, async () => {
			const bytes = await loadImageBytes(
				url,
				(status) => `Failed to load image from URL: ${url} (${status})`,
				this.downloads,
			);
			const info = rasterInfo(bytes);
			if (!['JPEG', 'PNG', 'WEBP', 'GIF', 'BMP'].includes(info.format))
				throw new Error(`Unsupported jsPDF image format: ${info.format}.`);
			return { bytes, ...info };
		});
	}

	/** @internal Load fixed-size artwork without requiring intrinsic SVG dimensions. */
	async preloadImage(source: string, svg = false) {
		if (svg) await this.#loadSvg(source);
		else await this.#loadRaster(source);
	}

	/**
	 * @description Get the intrinsic dimensions of an image.
	 * @param {String} url URL of the image.
	 */
	async getImageDimensions(
		url: string,
	): Promise<{ width: number; height: number }> {
		const { width, height } = await this.#loadRaster(url);
		return { width, height };
	}

	/** @internal */
	async renderImage(
		url: string,
		x: number,
		y: number,
		width: number,
		height: number,
	): Promise<this> {
		return this.#drawRaster(
			url,
			await this.#loadRaster(url),
			x,
			y,
			width,
			height,
		);
	}

	/** @internal The caller clips to the outer border or page. */
	async renderBackground(
		url: string,
		background: NormalizedBackground,
		x: number,
		y: number,
		width: number,
		height: number,
		borders?: Node['borders'],
	) {
		const left = borders?.left?.width ?? 0;
		const top = borders?.top?.width ?? 0;
		const areaWidth = width - left - (borders?.right?.width ?? 0);
		const areaHeight = height - top - (borders?.bottom?.width ?? 0);
		if (areaWidth <= 0 || areaHeight <= 0) return;
		const raster = await this.#loadRaster(url);
		const tile = backgroundPlacement(background, areaWidth, areaHeight, raster);
		tile.x += left;
		tile.y += top;
		const grid = backgroundGrid(background, tile, width, height);
		if (!grid) return;
		const tx = x + grid.x;
		const ty = y + grid.y;
		const { width: w, height: h } = tile;
		if (grid.columns === 1 && grid.rows === 1) {
			this.#drawRaster(url, raster, tx, ty, w, h);
			return;
		}
		// jsPDF writes 16 fractional digits. A zero pattern step is invalid PDF.
		if (!Number(w.toFixed(16)) || !Number(h.toFixed(16))) return;

		// PDF anchors patterns in default page space, not the current transform.
		// Share one pattern for placements separated by whole tile periods.
		const { doc } = this;
		const phaseX = ((tx % w) + w) % w;
		const phaseY = (((doc.internal.pageSize.height - ty) % h) + h) % h;
		const placement = [w, h, phaseX, phaseY].join(',');
		raster.patterns ??= new Map();
		let key = raster.patterns.get(placement);
		if (!key) {
			key = `background${++this.#patternCount}`;
			const pattern = doc.TilingPattern(
				[0, 0, w, h],
				w,
				h,
				undefined,
				doc.Matrix(1, 0, 0, 1, phaseX, phaseY),
			);
			doc.advancedAPI();
			doc.beginTilingPattern(pattern);
			try {
				this.#drawRaster(url, raster, 0, 0, w, h);
			} finally {
				doc.endTilingPattern(key, pattern);
				doc.compatAPI();
			}
			raster.patterns.set(placement, key);
		}
		// A pattern repeats both ways; restrict the fill to one strip on a fixed axis.
		doc
			.rect(
				background.repeatX ? x : tx,
				background.repeatY ? y : ty,
				background.repeatX ? width : w,
				background.repeatY ? height : h,
				null,
			)
			.fill({ key });
	}

	#drawRaster(
		url: string,
		{ bytes, format }: RasterImage,
		x: number,
		y: number,
		width: number,
		height: number,
	) {
		this.doc.addImage(bytes, format, x, y, width, height, url, 'FAST');
		return this;
	}

	/**
	 * @private
	 * @description Resolve async node state before pagination.
	 */
	async #prepareNodes(
		entries: (Node | ExplicitPage)[],
		paragraphs?: Map<number, Text>,
	): Promise<void> {
		await Promise.all(
			entries.map((node, i) => {
				if (node instanceof Text && paragraphs) {
					const previous = paragraphs.get(i);
					if (previous && node.reuseLines(previous)) return undefined;
					paragraphs.set(i, node);
				}
				return node instanceof Node && node.prepareForRender();
			}),
		);
		if (this.#endOfDocumentNode) {
			await this.#endOfDocumentNode.prepareForRender();
		}
	}

	async #prepareDecoration(node: Node, path: string, sample = false) {
		const entries = this.#inspect(node, path, false);
		if (sample) for (const entry of entries) entry.node.measurementOnly = true;
		if (!this.#diagnostics.errors.length) await node.prepareForRender();
		return { node, entries };
	}

	#occupiedHeight(node: Node): number {
		return node.flowHeight + node.flowMarginTop + node.flowMarginBottom;
	}

	#hasRendered = false;
	async #render(
		headerHeights: DecorationHeights,
		footerHeights: DecorationHeights,
		paragraphs: Map<number, Text>,
	): Promise<void> {
		if (this.#hasRendered) {
			// Replace even partially painted pages, keeping registered fonts and document settings.
			const [width, height] = this.pageSize;
			const count = this.doc.getNumberOfPages();
			this.doc.addPage(
				[width, height],
				width > height ? 'landscape' : 'portrait',
			);
			for (let i = count; i > 0; i--) this.doc.deletePage(i);
		}
		this.#hasRendered = true;
		this.navigation.clear();
		this.#decorationsPlaced = false;
		const { entries, closing } = await this.placeBody(
			headerHeights,
			footerHeights,
		);
		this.#endOfDocumentNode = closing ?? null;
		this.#placeDecorations();
		this.#decorationsPlaced = true;
		this.#ignoredBodyNodes = new WeakSet();
		checkGeometry(
			{
				...this.margins,
				headerHeight: this.#headerHeight,
				footerHeight: this.#footerHeight,
				headerGap: this.#headerMargin,
				footerGap: this.#footerMargin,
			},
			'renderer',
			this.#diagnostics.errors,
		);
		const body = entries.flatMap((node, i) =>
			node instanceof Node ? this.#inspect(node, `body[${i}]`, true) : [],
		);
		const end = this.#endOfDocumentNode
			? this.#inspect(this.#endOfDocumentNode, 'endOfDocument', false, false)
			: [];
		if (this.#diagnostics.errors.length) return;
		const hasFlow =
			entries.some((node) => node instanceof Node) ||
			!entries.length ||
			this.#endOfDocumentNode;
		const flowKey = this.pageSize.join(',');
		const autoHeader = this.#headerHeightExplicit
			? null
			: this.#headerNodeFactory;
		const autoFooter = this.#footerHeightExplicit
			? null
			: this.#footerNodeFactory;
		const flowHeight = async (
			factory: HeaderFooterNodeFactory,
			heights: DecorationHeights,
			path: string,
		) => {
			// The first sheet may be an explicit page of a different size.
			if (
				heights.canSample &&
				(!entries.length || entries[0] instanceof Node)
			) {
				const sample = factory({ pageNumber: 1, totalPages: 1 });
				await this.#prepareDecoration(sample, path, true);
				if (!this.#diagnostics.errors.length)
					heights.sample(flowKey, this.#occupiedHeight(sample));
			}
			return heights.get(flowKey);
		};
		let staticHeader = this.#headerNode
			? await this.#prepareDecoration(this.#headerNode, 'header')
			: null;
		if (this.#diagnostics.errors.length) return;
		if (staticHeader && !this.#headerHeightExplicit)
			this.#headerHeight = this.#occupiedHeight(staticHeader.node);
		else if (hasFlow && autoHeader)
			this.#headerHeight = await flowHeight(
				autoHeader,
				headerHeights,
				'header',
			);
		let staticFooter = this.#footerNode
			? await this.#prepareDecoration(this.#footerNode, 'footer')
			: null;
		if (this.#diagnostics.errors.length) return;
		if (staticFooter && !this.#footerHeightExplicit)
			this.#footerHeight = this.#occupiedHeight(staticFooter.node);
		else if (hasFlow && autoFooter)
			this.#footerHeight = await flowHeight(
				autoFooter,
				footerHeights,
				'footer',
			);
		if (this.#diagnostics.errors.length) return;
		await this.#prepareNodes(
			entries,
			autoHeader || autoFooter ? paragraphs : undefined,
		);
		if (this.#diagnostics.errors.length) return;
		const bodyHeight = this.contentHeight;
		if (hasFlow)
			checkPageBody(
				this.contentWidth,
				bodyHeight,
				'renderer',
				this.#diagnostics.errors,
			);
		if (this.#diagnostics.errors.length) return;
		this.#checkLayout(body, bodyHeight);
		this.#checkLayout(end, bodyHeight);
		if (this.#diagnostics.errors.length) return;
		const pages = this.#splitPages(entries);
		if (this.#diagnostics.errors.length) return;
		const lastPage = pages.at(-1);
		const lastPageIsEmpty = Array.isArray(lastPage) && lastPage.length === 0;
		const defaultHeaderHeight = this.#headerHeight;
		const defaultFooterHeight = this.#footerHeight;
		const headers = [];
		const footers = [];
		if (autoHeader || autoFooter) {
			// Earlier measurements must not reduce the space for later decorations.
			if (autoHeader) this.#headerHeight = 0;
			if (autoFooter) this.#footerHeight = 0;
			// Only the default size has flow content. Explicit pages are laid out below.
			for (const [i, page] of pages.entries()) {
				this.activePageSize = Array.isArray(page) ? this.pageSize : page.size;
				const key = this.activePageSize.join(',');
				const flow = hasFlow && key === flowKey;
				const context = { pageNumber: i + 1, totalPages: pages.length };
				if (autoHeader) {
					const header = await this.#prepareDecoration(
						autoHeader(context),
						`header[${i + 1}]`,
					);
					if (this.#diagnostics.errors.length) return;
					headers.push(header);
					headerHeights.reserve(
						key,
						context.pageNumber,
						this.#occupiedHeight(header.node),
						flow ? defaultHeaderHeight : undefined,
					);
				}
				if (autoFooter) {
					const footer = await this.#prepareDecoration(
						autoFooter(context),
						`footer[${i + 1}]`,
					);
					if (this.#diagnostics.errors.length) return;
					footers.push(footer);
					footerHeights.reserve(
						key,
						context.pageNumber,
						this.#occupiedHeight(footer.node),
						flow ? defaultFooterHeight : undefined,
					);
				}
			}
			if (headerHeights.needsLayout || footerHeights.needsLayout) return;
		}
		let staticKey = flowKey;
		for (let i = 0; i < pages.length; i++) {
			const page = pages[i];
			const dimensions = Array.isArray(page) ? this.pageSize : page.size;
			this.activePageSize = dimensions;
			const [width, height] = dimensions;
			const size = this.doc.internal.pageSize;
			if (i > 0)
				this.doc.addPage(
					[width, height],
					width > height ? 'landscape' : 'portrait',
				);
			else if (dimensions !== this.pageSize) {
				[size.width, size.height] = [width, height];
			}
			const key = dimensions.join(',');
			if (autoHeader) this.#headerHeight = headerHeights.get(key);
			if (autoFooter) this.#footerHeight = footerHeights.get(key);
			if (key !== staticKey) {
				if (staticHeader)
					staticHeader = await this.#prepareDecoration(
						staticHeader.node,
						'header',
					);
				if (staticFooter)
					staticFooter = await this.#prepareDecoration(
						staticFooter.node,
						'footer',
					);
				staticKey = key;
			}
			if (this.#diagnostics.errors.length) return;
			if (staticHeader && !this.#headerHeightExplicit)
				this.#headerHeight = this.#occupiedHeight(staticHeader.node);
			if (staticFooter && !this.#footerHeightExplicit)
				this.#footerHeight = this.#occupiedHeight(staticFooter.node);
			const context = { pageNumber: i + 1, totalPages: pages.length };
			const header =
				headers[i] ??
				staticHeader ??
				(this.#headerNodeFactory &&
					(await this.#prepareDecoration(
						this.#headerNodeFactory(context),
						`header[${i + 1}]`,
					)));
			const footer =
				footers[i] ??
				staticFooter ??
				(this.#footerNodeFactory &&
					(await this.#prepareDecoration(
						this.#footerNodeFactory(context),
						`footer[${i + 1}]`,
					)));
			if (this.#diagnostics.errors.length) return;
			let nodes: Node[];
			if (Array.isArray(page)) {
				nodes = page;
			} else {
				const node =
					typeof page.content === 'function'
						? await page.content()
						: page.content;
				const entries = this.#inspect(
					node,
					`explicitPage[${i + 1}]`,
					false,
					true,
				);
				if (this.#diagnostics.errors.length) return;
				const height = size.height - this.totalPageMargins;
				checkPageBody(
					this.contentWidth,
					height,
					`explicitPage[${i + 1}]`,
					this.#diagnostics.errors,
				);
				if (this.#diagnostics.errors.length) return;
				await node.prepareForRender();
				this.#checkLayout(entries, height);
				nodes = this.omitEmptyBodyNode(node) ? [] : [node];
			}
			if (header) this.#checkLayout(header.entries, this.#headerHeight);
			if (this.#diagnostics.errors.length) return;
			this.doc.setFillColor(
				this.#backgroundColor[0],
				this.#backgroundColor[1],
				this.#backgroundColor[2],
			);
			const alpha = this.#backgroundColor[3];
			if (alpha !== undefined) setOpacity(this.doc, alpha);
			this.doc.rect(
				0,
				0,
				this.doc.internal.pageSize.width,
				this.doc.internal.pageSize.height,
				'F',
			);
			if (alpha !== undefined) setOpacity(this.doc, 1);
			if (this.#backgroundImage !== null) {
				await this.renderBackground(
					this.#backgroundImage,
					this.#background,
					0,
					0,
					this.doc.internal.pageSize.width,
					this.doc.internal.pageSize.height,
				);
			}
			await this.#renderHeader(header?.node ?? null);
			let currentY = this.#bodyTop;
			for (let index = 0; index < nodes.length; index++) {
				const node = nodes[index];
				const previous = nodes[index - 1];
				await node.render(
					this.margins.marginLeft,
					currentY + node.flowOffset(previous),
					index === nodes.length - 1 &&
						i === pages.length - (lastPageIsEmpty ? 2 : 1),
					index === 0,
				);
				currentY += node.flowHeight + node.gapAfter(previous);
			}
			if (footer) this.#checkLayout(footer.entries, this.#footerHeight);
			if (this.#diagnostics.errors.length) return;
			await this.#renderFooter(footer?.node ?? null);
			this.#headerHeight = defaultHeaderHeight;
			this.#footerHeight = defaultFooterHeight;
		}
		if (this.#endOfDocumentNode) {
			await this.#endOfDocumentNode.render(
				this.margins.marginLeft,
				this.doc.internal.pageSize.height -
					this.#occupiedHeight(this.#endOfDocumentNode) -
					this.bodyBottomSpace,
				true,
			);
		}
		this.navigation.finish(this.doc);
	}

	get #bodyTop(): number {
		return this.margins.marginTop + this.#headerHeight + this.#headerMargin;
	}

	/** @internal Space reserved below the body, in PDF units. */
	get bodyBottomSpace(): number {
		return this.margins.marginBottom + this.#footerHeight + this.#footerMargin;
	}

	#decorationsPlaced = false;
	get totalPageMargins(): number {
		if (!this.#decorationsPlaced) return super.totalPageMargins;
		return this.#bodyTop + this.bodyBottomSpace;
	}

	#ignoredBodyNodes = new WeakSet<Node>();
	#diagnostics: RenderDiagnostics = { errors: [], warnings: [] };
	#inspect(node: Node, path: string, flow: boolean, singlePage = false) {
		return inspectLayout(
			node,
			path,
			flow,
			{ Column, Page, PageBreak },
			this.#diagnostics,
			this,
			singlePage,
		);
	}
	#checkLayout(
		entries: ReturnType<typeof inspectLayout<Node>>,
		height: number,
	) {
		checkWidths(entries, this.contentWidth, Row, this.#diagnostics.errors);
		for (const entry of heightLimits(entries, height)) {
			const { node } = entry;
			if (entry.breakable && node instanceof Text) {
				checkHeight(
					{ ...entry, breakable: false },
					node.minimumFragmentHeight,
					this.#diagnostics.errors,
				);
				continue;
			}
			checkHeight(
				entry,
				node.fixedHeight >= 0 ? node.height : node.flowHeight,
				this.#diagnostics.errors,
			);
		}
	}
	/** @internal Report an empty body node once, even if layout revisits it. */
	omitEmptyBodyNode(node: Node): boolean {
		if (node instanceof Column && node.hasFlowBreak) return false;
		if (!node.emptyFlowBox) return false;
		if (!this.#ignoredBodyNodes.has(node)) {
			this.#ignoredBodyNodes.add(node);
			node.warnings?.push({
				code: 'empty-body-node',
				message: `Skipping zero-height body node (${node.constructor.name}).`,
			});
		}
		return true;
	}

	/**
	 * @private
	 * @description Split the nodes into pages.
	 * @returns {Array} Array of pages with nodes split to fit on the page.
	 */
	#splitPages(nodes: (Node | ExplicitPage)[]): (Node[] | ExplicitPage)[] {
		const pageMargins = this.totalPageMargins;

		const pages: (Node[] | ExplicitPage)[] = [];
		let currentPageContent: Node[] = [];
		let currentPagePos = pageMargins;
		let breakPageNext = false;
		let forceEmptyPage = false;
		for (let i = 0; i < nodes.length; i++) {
			const node = nodes[i];
			if (!(node instanceof Node)) {
				if (currentPageContent.length > 0) pages.push(currentPageContent);
				pages.push(node);
				currentPageContent = [];
				currentPagePos = pageMargins;
				breakPageNext = false;
				forceEmptyPage = false;
				continue;
			}
			if (node instanceof PageBreak) {
				if (node.skipIfEmpty) {
					// Defer weak breaks so an adjacent strong break consumes the same boundary.
					breakPageNext = true;
					continue;
				}
				pages.push(currentPageContent);
				currentPageContent = [];
				currentPagePos = pageMargins;
				breakPageNext = false;
				forceEmptyPage = true;
				continue;
			}
			if (node instanceof Column && node.hasFlowBreak) {
				const splits = node.split(
					breakPageNext
						? pageMargins
						: currentPagePos + node.flowOffset(currentPageContent.at(-1)),
				);
				nodes.splice(i, 1, ...splits);
				i--;
				continue;
			}
			if (this.omitEmptyBodyNode(node)) {
				breakPageNext ||= node.endsPage;
				continue;
			}
			if (breakPageNext) {
				if (currentPageContent.length) pages.push(currentPageContent);
				currentPageContent = [];
				currentPagePos = pageMargins;
				breakPageNext = false;
			}
			const height = node.flowHeight;
			const previousNode = currentPageContent.at(-1);
			if (
				currentPagePos + height + node.gapAfter(previousNode) >
				this.doc.internal.pageSize.height
			) {
				if (node.splittable && node.fixedHeight < 0) {
					const splits = node.split(
						currentPagePos + node.flowOffset(previousNode),
						0,
						currentPageContent.length === 0,
					);
					if (
						splits.length > 0 &&
						!(splits.length === 1 && splits[0] === node)
					) {
						nodes.splice(i, 1, ...splits);
						i--;
						continue;
					}
				}
				if (height + pageMargins > this.doc.internal.pageSize.height + 0.01) {
					this.#diagnostics.errors.push({
						code: 'vertical-overflow',
						message: `${node.constructor.name} could not produce a fragment that fits a fresh page body.`,
					});
					continue;
				}
				// An indivisible node that fits a fresh page moves there intact.
				const nextPage: Node[] = [];
				currentPagePos = pageMargins;
				while (currentPageContent.at(-1)?.breakAfter === 'avoid') {
					const previous = currentPageContent[currentPageContent.length - 1];
					const first = nextPage[0];
					const addedHeight =
						previous.flowHeight + (first?.gapAfter(previous) ?? 0);
					if (
						currentPagePos +
							addedHeight +
							height +
							node.gapAfter(nextPage.at(-1) ?? previous) >
						this.doc.internal.pageSize.height
					)
						break;
					currentPageContent.pop();
					nextPage.unshift(previous);
					currentPagePos += addedHeight;
				}
				if (currentPageContent.length > 0) pages.push(currentPageContent);
				currentPageContent = nextPage;
			}
			currentPagePos += height + node.gapAfter(currentPageContent.at(-1));
			currentPageContent.push(node);
			forceEmptyPage = false;
			breakPageNext = node.endsPage;
		}
		if (this.#endOfDocumentNode) {
			if (breakPageNext && currentPageContent.length) {
				pages.push(currentPageContent);
				currentPageContent = [];
				currentPagePos = pageMargins;
			}
			if (
				(currentPageContent.length > 0 || pages.length === 0) &&
				this.#occupiedHeight(this.#endOfDocumentNode) + currentPagePos >
					this.doc.internal.pageSize.height
			) {
				pages.push(currentPageContent);
				currentPageContent = [];
			}
			pages.push(currentPageContent);
		} else if (
			currentPageContent.length > 0 ||
			forceEmptyPage ||
			(!pages.length && (this.header || this.footer))
		) {
			pages.push(currentPageContent);
		}
		return pages;
	}

	/**
	 * @private
	 * @description Render the header of the PDF.
	 */
	async #renderHeader(headerNode: Node | null): Promise<void> {
		if (!headerNode) return;
		await headerNode.render(
			this.margins.marginLeft,
			this.margins.marginTop,
			false,
		);
	}

	/**
	 * @private
	 * @description Render the footer of the PDF.
	 */
	async #renderFooter(footerNode: Node | null): Promise<void> {
		if (!footerNode) return;
		const y =
			this.doc.internal.pageSize.height -
			(this.#footerHeight + this.margins.marginBottom);
		await footerNode.render(this.margins.marginLeft, y, false);
	}

	#pending?: Promise<RenderResult>;

	/**
	 * @description Render and return the PDF document as an ArrayBuffer.
	 */
	toArrayBuffer(): Promise<RenderResult> {
		this.#pending ??= this.#renderResult().finally(() => {
			this.activePageSize = this.pageSize;
			this.#decorationsPlaced = false;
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
		const metrics = {
			durationMs: 0,
			layoutMs: 0,
			exportMs: 0,
			renderPasses: 0,
			passes: [],
			downloadCount: 0,
			downloadMs: 0,
		};
		const diagnostics: RenderDiagnostics = { errors: [], warnings: [] };
		this.#diagnostics = diagnostics;
		if (this.useBundledFonts)
			this.#families.warnFallbackOverride(diagnostics.warnings);
		let pdf: ArrayBuffer | null = null;
		try {
			const paragraphs = new Map<number, Text>();
			await this.renderWithDecorations(
				diagnostics,
				metrics,
				(headerHeights, footerHeights) =>
					this.#render(headerHeights, footerHeights, paragraphs),
			);
			if (!diagnostics.errors.length) {
				const exportStart = performance.now();
				try {
					pdf = this.doc.toUint8Array().buffer;
				} finally {
					metrics.exportMs = performance.now() - exportStart;
				}
			}
		} catch (error) {
			recordRenderFailure(diagnostics, error);
		}
		metrics.downloadCount = this.downloads.count;
		metrics.downloadMs = this.downloads.durationMs;
		metrics.durationMs = performance.now() - start;
		metrics.layoutMs = metrics.durationMs - metrics.exportMs;
		return {
			pdf,
			totalPages: pdf ? this.doc.getNumberOfPages() : null,
			diagnostics,
			metrics,
		};
	}

	protected attach(layout: Node) {
		return layout.attach(this);
	}
	/** Measure at the available parent width. Render to check final page fit. */
	async measure(node: AuthoredNode, options: MeasureOptions = {}) {
		return measureNode(node, options, this.measurementContext(node), (layout) =>
			this.measureBox(layout),
		);
	}
	protected async measureBox(layout: Node) {
		return { width: layout.width, height: layout.flowHeight };
	}

	#placeDecorations() {
		if (this.header) {
			const { node, options } = this.header;
			const header = this.placeDecoration(node);
			this.#headerNodeFactory = typeof header === 'function' ? header : null;
			this.#headerNode = header instanceof Node ? header : null;
			this.#headerHeightExplicit = options.height !== undefined;
			this.#headerHeight = points(options.height ?? 0);
			this.#headerMargin = points(
				options.marginBottom ?? DEFAULT_DECORATION_MARGIN,
			);
		}
		if (this.footer) {
			const { options } = this.footer;
			const footer = this.placeDecoration(this.footer.node);
			this.#footerNodeFactory = typeof footer === 'function' ? footer : null;
			this.#footerNode = footer instanceof Node ? footer : null;
			this.#footerHeightExplicit = options.height !== undefined;
			this.#footerHeight = points(options.height ?? 0);
			this.#footerMargin = points(
				options.marginTop ?? DEFAULT_DECORATION_MARGIN,
			);
		}
	}
}
