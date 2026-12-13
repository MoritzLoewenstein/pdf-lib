import { jsPDF } from 'jspdf';
import { Document, type FooterHeights } from '../shared/document.ts';
import type { FontPreset } from '../shared/font-assets.ts';
import {
	bundledFontFamily,
	defaultFontPreset,
	staticFontFaces,
} from '../shared/font-assets.ts';
import { FontFamilies, fontFace, loadFontFace } from '../shared/font-face.ts';
import type { Headings } from '../shared/headings.ts';
import {
	cachedImage,
	loadImageBytes,
	rasterInfo,
} from '../shared/image-source.ts';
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
import type { PageDimensions } from '../shared/page-size.ts';
import type { PageRenderContext, RendererOptions } from '../shared/renderer.ts';
import { svgDimensions, svgSource } from '../shared/svg.ts';
import {
	type AutoLinkBehavior,
	DEFAULT_DECORATION_MARGIN,
	DEFAULT_FONT_SIZE,
	type EndOfDocumentBackground,
	type FontFaceOptions,
} from '../shared/types.ts';
import { convertColor } from '../shared/util.ts';
import { Column } from './Column.ts';
import { RichTextFlow } from './Delta.ts';
import { Image as ImageLayout } from './Image.ts';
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

type RasterImage = ReturnType<typeof rasterInfo> & { bytes: Uint8Array };

/**
 * @class Renderer
 */
export class Renderer extends Document<Node> {
	#headerHeight = 0;
	#headerMargin = 0;
	#headerHeightExplicit = false;
	#headerNode: Node | null = null;
	#footerHeight = 0;
	#footerMargin = 0;
	#footerHeightExplicit = false;
	#footerNode: Node | null = null;
	#footerNodeFactory: HeaderFooterNodeFactory | null = null;

	#endOfDocumentNode: Node | null = null;
	#endOfDocumentBackground: EndOfDocumentBackground | undefined;
	#backgroundColor: ReturnType<typeof convertColor>;
	#backgroundImage: string | null;

	#imagePromises = new Map<string, Promise<HTMLImageElement>>();
	#rasters = new Map<string, Promise<RasterImage>>();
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
	readonly language?: string;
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
		language,
		...pageOptions
	}: RendererOptions = {}) {
		super(
			{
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
		this.language = language;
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
		});
		this.doc.setProperties({ title, author });
		// jsPDF accepts only its built-in list of language codes and ignores others.
		if (language)
			this.doc.setLanguage(language as Parameters<jsPDF['setLanguage']>[0]);
		this.#backgroundColor = convertColor(backgroundColor);
		this.#backgroundImage = backgroundImage;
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
				const file = `${bundledFontFamily}-${style}.ttf`;
				this.doc.addFileToVFS(file, data);
				this.doc.addFont(file, bundledFontFamily, style);
			}),
		);
		return bundledFontFamily;
	}

	/** Register a static TrueType face using its metadata and an optional family alias. */
	async addFont(
		source: string | Uint8Array,
		options: { fontFamily?: string } = {},
	): Promise<void> {
		const face = await loadFontFace(source, options);
		if (face.variable) {
			throw new Error(
				'jsPDF does not support variable fonts. Use a static TrueType file for each weight and style, or use Typst.',
			);
		}
		const { name, bytes } = face;
		const style = fontFace(face);
		const fileName = `${name}-${style}.ttf`;
		this.doc.addFileToVFS(fileName, bytes.toBase64());
		this.doc.addFont(fileName, name, style);
		this.#families.add(face);
	}

	/**
	 * @description Loading an Images data from a URL.
	 * @private
	 * @param {String} url URL of the image to load.
	 * @returns {Promise} Promise that resolves with the loaded image.
	 */
	#loadImage(url: string): Promise<HTMLImageElement> {
		return cachedImage(
			this.#imagePromises,
			url,
			() =>
				new Promise<HTMLImageElement>((resolve, reject) => {
					const img = new Image();
					img.onload = () => resolve(img);
					img.onerror = reject;
					img.src = url;
				}),
		);
	}

	#loadSvg(source: string): Promise<string> {
		source = svgSource(source);
		return cachedImage(this.#svgPromises, source, async () => {
			const bytes = await loadImageBytes(
				source,
				(status) => `Failed to load SVG (${status}): ${source}`,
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
				'jsPDF Svg rendering requires a browser DOM and svg2pdf.js. Use the Typst backend for SVG in Node.',
			);
		}
		const parsed = new DOMParser().parseFromString(
			await this.#loadSvg(source),
			'image/svg+xml',
		);
		if (
			parsed.querySelector('parsererror') ||
			parsed.documentElement.localName !== 'svg'
		) {
			throw new Error('Invalid SVG document.');
		}
		const { svg2pdf } = await import('svg2pdf.js');
		await svg2pdf(parsed.documentElement, this.doc, { x, y, width, height });
	}

	#hasBrowserImageSupport(): boolean {
		return typeof Image !== 'undefined';
	}

	#loadRaster(url: string): Promise<RasterImage> {
		return cachedImage(this.#rasters, url, async () => {
			const bytes = this.#hasBrowserImageSupport()
				? await this.#prepareBrowserImage(url)
				: await loadImageBytes(
						url,
						(status) => `Failed to load image from URL: ${url} (${status})`,
					);
			return { bytes, ...rasterInfo(bytes) };
		});
	}

	/**
	 * @description Get the intrinsic dimensions of an image.
	 * @param {String} url URL of the image.
	 */
	async getImageDimensions(
		url: string,
	): Promise<{ width: number; height: number }> {
		if (!this.#hasBrowserImageSupport()) {
			const { width, height } = await this.#loadRaster(url);
			return { width, height };
		}
		const img = await this.#loadImage(url);
		return {
			width: img.naturalWidth || img.width,
			height: img.naturalHeight || img.height,
		};
	}

	async #prepareBrowserImage(url: string): Promise<Uint8Array> {
		const response = await fetch(url);
		if (!response.ok) {
			throw new Error(`Failed to load PDF image (${response.status})`);
		}
		const blob = await response.blob();
		const signature = new Uint8Array(await blob.slice(0, 2).arrayBuffer());
		if (signature[0] !== 0xff || signature[1] !== 0xd8) {
			return new Uint8Array(await blob.arrayBuffer());
		}

		// Temporary workaround until jsPDF handles JPEG EXIF orientation: https://github.com/parallax/jsPDF/pull/4025
		const bitmap = await createImageBitmap(blob, {
			imageOrientation: 'from-image',
		});
		try {
			const canvas = document.createElement('canvas');
			canvas.width = bitmap.width;
			canvas.height = bitmap.height;
			const context = canvas.getContext('2d');
			if (!context) throw new Error('Could not prepare JPEG for PDF export');
			context.drawImage(bitmap, 0, 0);
			const jpeg = await new Promise<Blob | null>((resolve) =>
				canvas.toBlob(resolve, 'image/jpeg'),
			);
			if (!jpeg) throw new Error('Could not encode JPEG for PDF export');
			return new Uint8Array(await jpeg.arrayBuffer());
		} finally {
			bitmap.close();
		}
	}

	/** @internal */
	async renderImage(
		url: string,
		x: number,
		y: number,
		width: number,
		height: number,
	): Promise<this> {
		const { bytes, format } = await this.#loadRaster(url);
		this.doc.addImage(bytes, format, x, y, width, height, url, 'FAST');
		return this;
	}

	/**
	 * @private
	 * @description Resolve async node state before pagination.
	 */
	async #prepareNodes(
		entries: (Node | ExplicitPage)[],
		paragraphs: Map<number, Text>,
	): Promise<void> {
		await Promise.all(
			entries.map((node, i) => {
				if (
					node instanceof Text &&
					this.#footerNodeFactory &&
					!this.#footerHeightExplicit
				) {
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

	async #prepareHeader(): Promise<void> {
		if (this.#headerNode) {
			await this.#headerNode.prepareForRender();
			if (!this.#headerHeightExplicit) {
				this.#headerHeight = this.#occupiedHeight(this.#headerNode);
			}
		}
	}

	async #prepareFooter(node: Node | null): Promise<void> {
		if (!node) return;
		this.#inspect(node, 'footer', false);
		if (this.#diagnostics.errors.length) return;
		await node.prepareForRender();
		if (!this.#footerHeightExplicit) {
			this.#footerHeight = this.#occupiedHeight(node);
		}
	}

	#occupiedHeight(node: Node): number {
		return node.flowHeight + node.flowMarginTop + node.flowMarginBottom;
	}

	#hasRendered = false;
	async #render(
		heights: FooterHeights,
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
		const entries = this.placeBody();
		this.#placeDecorations();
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
		const header = this.#headerNode
			? this.#inspect(this.#headerNode, 'header', false)
			: [];
		const end = this.#endOfDocumentNode
			? this.#inspect(this.#endOfDocumentNode, 'endOfDocument', false, false)
			: [];
		if (this.#diagnostics.errors.length) return;
		const hasFlow =
			entries.some((node) => node instanceof Node) ||
			!entries.length ||
			this.#endOfDocumentNode;
		const flowKey = this.pageSize.join(',');
		await this.#prepareHeader();
		if (this.#footerNode) await this.#prepareFooter(this.#footerNode);
		else if (
			hasFlow &&
			this.#footerNodeFactory &&
			!this.#footerHeightExplicit
		) {
			// The first sheet may be an explicit page of a different size.
			if (
				heights.canSample &&
				(!entries.length || entries[0] instanceof Node)
			) {
				await this.#prepareFooter(
					this.#footerNodeFactory({ pageNumber: 1, totalPages: 1 }),
				);
				heights.sample(flowKey, this.#footerHeight);
			} else this.#footerHeight = heights.get(flowKey);
		}
		if (this.#diagnostics.errors.length) return;
		await this.#prepareNodes(entries, paragraphs);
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
		const footers: Node[] = [];
		if (this.#footerNodeFactory && !this.#footerHeightExplicit) {
			// Only the default size has flow content. Explicit pages are laid out below.
			for (const [i, page] of pages.entries()) {
				this.activePageSize = Array.isArray(page) ? this.pageSize : page.size;
				const key = this.activePageSize.join(',');
				// Measure each footer without subtracting an earlier footer from its space.
				this.#footerHeight = 0;
				const footer = this.#footerNodeFactory({
					pageNumber: i + 1,
					totalPages: pages.length,
				});
				await this.#prepareFooter(footer);
				if (this.#diagnostics.errors.length) return;
				footers.push(footer);
				heights.reserve(
					key,
					this.#footerHeight,
					hasFlow && key === flowKey ? defaultFooterHeight : undefined,
				);
			}
			if (heights.needsLayout) return;
		}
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
			const footer =
				footers[i] ??
				this.#footerNodeFactory?.({
					pageNumber: i + 1,
					totalPages: pages.length,
				}) ??
				this.#footerNode;
			if (footers[i]) this.#footerHeight = heights.get(dimensions.join(','));
			else await this.#prepareFooter(footer);
			if (this.#diagnostics.errors.length) return;
			let nodes: Node[];
			if (Array.isArray(page)) {
				if (i > 0 && !Array.isArray(pages[i - 1])) await this.#prepareHeader();
				nodes = page;
			} else {
				await this.#prepareHeader();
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
			this.#checkLayout(header, this.#headerHeight);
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
				await this.renderImage(
					this.#backgroundImage,
					0,
					0,
					this.doc.internal.pageSize.width,
					this.doc.internal.pageSize.height,
				);
			}
			await this.#renderHeader();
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
			if (footer)
				this.#checkLayout(
					this.#inspect(
						footer,
						this.#footerNodeFactory ? `footer[${i + 1}]` : 'footer',
						false,
					),
					this.#footerHeight,
				);
			if (this.#diagnostics.errors.length) return;
			await this.#renderFooter(footer);
			this.#headerHeight = defaultHeaderHeight;
			this.#footerHeight = defaultFooterHeight;
		}
		if (this.#endOfDocumentNode) {
			if (this.#endOfDocumentBackground && lastPageIsEmpty) {
				const backgroundNode = new Node({
					width: this.contentWidth,
					height: this.doc.internal.pageSize.height - this.totalPageMargins,
					...this.#endOfDocumentBackground,
				}).attach(this);
				await backgroundNode.render(this.margins.marginLeft, this.#bodyTop);
			}
			await this.#endOfDocumentNode.render(
				this.margins.marginLeft,
				this.doc.internal.pageSize.height -
					this.#occupiedHeight(this.#endOfDocumentNode) -
					this.bodyBottomSpace,
				true,
			);
		}
	}

	get #bodyTop(): number {
		return this.margins.marginTop + this.#headerHeight + this.#headerMargin;
	}

	/** @internal Space reserved below the body, in PDF units. */
	get bodyBottomSpace(): number {
		return this.margins.marginBottom + this.#footerHeight + this.#footerMargin;
	}

	get totalPageMargins(): number {
		if (!this.#pending) return super.totalPageMargins;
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
			(!pages.length &&
				(this.#headerNode || this.#footerNode || this.#footerNodeFactory))
		) {
			pages.push(currentPageContent);
		}
		return pages;
	}

	/**
	 * @private
	 * @description Render the header of the PDF.
	 */
	async #renderHeader(): Promise<void> {
		if (!this.#headerNode) return;
		await this.#headerNode.render(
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
			this.#pending = undefined;
		});
		return this.#pending;
	}

	toUint8Array() {
		return this.toArrayBuffer().then(asUint8Array);
	}

	async #renderResult(): Promise<RenderResult> {
		const diagnostics: RenderDiagnostics = { errors: [], warnings: [] };
		this.#diagnostics = diagnostics;
		if (this.useBundledFonts)
			this.#families.warnFallbackOverride(diagnostics.warnings);
		let pdf: ArrayBuffer | null = null;
		try {
			const paragraphs = new Map<number, Text>();
			await this.renderWithFooters(diagnostics, (heights) =>
				this.#render(heights, paragraphs),
			);
			if (!diagnostics.errors.length) pdf = this.doc.output('arraybuffer');
		} catch (error) {
			recordRenderFailure(diagnostics, error);
		}
		return { pdf, diagnostics };
	}

	protected attach(layout: Node) {
		return layout.attach(this);
	}
	protected async measureBox(layout: Node) {
		return { width: layout.width, height: layout.flowHeight };
	}

	#placeDecorations() {
		if (this.header) {
			const { node, options } = this.header;
			this.#headerNode = this.place(node);
			this.#headerHeightExplicit = options.height !== undefined;
			this.#headerHeight = points(options.height ?? 0);
			this.#headerMargin = points(
				options.marginBottom ?? DEFAULT_DECORATION_MARGIN,
			);
		}
		if (this.footer) {
			const { options } = this.footer;
			const footer = this.placeFooter();
			this.#footerNodeFactory = typeof footer === 'function' ? footer : null;
			this.#footerNode = footer instanceof Node ? footer : null;
			this.#footerHeightExplicit = options.height !== undefined;
			this.#footerHeight = points(options.height ?? 0);
			this.#footerMargin = points(
				options.marginTop ?? DEFAULT_DECORATION_MARGIN,
			);
		}
		if (this.end) {
			this.#endOfDocumentNode = this.place(this.end.node);
			this.#endOfDocumentBackground = this.end.background;
		}
	}
}
