import { jsPDF } from 'jspdf';
import type { FontPreset } from '../shared/font-assets.ts';
import {
	bundledFontFamily,
	defaultFontPreset,
	jspdfFontFaces,
} from '../shared/font-assets.ts';
import type { Headings } from '../shared/headings.ts';
import {
	cachedImage,
	loadImageBytes,
	rasterInfo,
} from '../shared/image-source.ts';
import {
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
import { type Length, points } from '../shared/length.ts';
import {
	type PageDimensions,
	type PageOptions,
	pageDimensions,
} from '../shared/page-size.ts';
import { svgDimensions, svgSource } from '../shared/svg.ts';
import type { CellDefaults } from '../shared/table.ts';
import {
	type AutoLinkBehavior,
	type ColorInput,
	DEFAULT_DECORATION_MARGIN,
	DEFAULT_FONT_SIZE,
	DEFAULT_PAGE_MARGIN,
	type DocumentMetadata,
	type EndOfDocumentBackground,
	type FooterOptions,
	type HeaderOptions,
	type ListOptions,
	type PageMargins,
} from '../shared/types.ts';
import { convertColor } from '../shared/util.ts';
import { Column } from './Column.ts';
import { Node } from './Node.ts';
import { Page } from './Page.ts';
import { PageBreak } from './PageBreak.ts';
import { Row } from './Row.ts';
import { Text } from './Text.ts';

export interface RendererOptions
	extends PageOptions,
		PageMargins,
		DocumentMetadata,
		ListOptions,
		CellDefaults {
	/** Base font size for text and scaled headings. Defaults to 12 pt. */
	fontSize?: Length;
	headings?: Headings;
	autoLinkBehavior?: AutoLinkBehavior;
	fontPreset?: FontPreset;
	backgroundColor?: ColorInput;
	backgroundImage?: string | null;
}

interface PageRenderContext {
	pageNumber: number;
	totalPages: number;
}

type HeaderFooterNodeFactory = (context: PageRenderContext) => Node;
type PageContent = Node | (() => Node | Promise<Node>);
type ExplicitPage = {
	content: PageContent;
	size: PageDimensions;
};

type NodeImageInfo = ReturnType<typeof rasterInfo> & { bytes: Uint8Array };

/**
 * @class Renderer
 */
export class Renderer {
	#headerHeight = 0;
	#headerMargin = 0;
	#headerHeightExplicit = false;
	#headerNode: Node | null = null;
	#nodes: (Node | ExplicitPage)[] = [];
	readonly #pageSize: PageDimensions;
	#footerHeight = 0;
	#footerMargin = 0;
	#footerHeightExplicit = false;
	#footerNode: Node | null = null;
	#footerNodeFactory: HeaderFooterNodeFactory | null = null;

	#marginTop: number;
	#marginRight: number;
	#marginBottom: number;
	#marginLeft: number;
	#endOfDocumentNode: Node | null = null;
	#endOfDocumentBackground: EndOfDocumentBackground | undefined;
	#backgroundColor: number[];
	#backgroundImage: string | null;

	#imagePromises = new Map<string, Promise<HTMLImageElement>>();
	#browserImageBytes = new Map<string, Promise<Uint8Array>>();
	#nodeImagePromises = new Map<string, Promise<NodeImageInfo>>();
	#svgPromises = new Map<string, Promise<string>>();
	#fontPreset: FontPreset;
	doc: jsPDF;
	readonly defaultFont = bundledFontFamily;
	readonly fontSize: number;
	readonly language?: string;
	readonly headings?: Headings;
	readonly autoLinkBehavior: AutoLinkBehavior;
	readonly orderedList?: RendererOptions['orderedList'];
	readonly unorderedList?: RendererOptions['unorderedList'];
	readonly gridCell?: RendererOptions['gridCell'];
	readonly tableCell?: RendererOptions['tableCell'];

	constructor({
		size,
		marginTop = DEFAULT_PAGE_MARGIN,
		marginRight = DEFAULT_PAGE_MARGIN,
		marginBottom = DEFAULT_PAGE_MARGIN,
		marginLeft = DEFAULT_PAGE_MARGIN,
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
	}: RendererOptions = {}) {
		this.fontSize = points(fontSize);
		this.language = language;
		this.headings = headings;
		this.autoLinkBehavior = autoLinkBehavior;
		this.orderedList = orderedList;
		this.unorderedList = unorderedList;
		this.gridCell = gridCell;
		this.tableCell = tableCell;
		this.#fontPreset = fontPreset;
		this.#pageSize = pageDimensions(size);
		const [width, height] = this.#pageSize;
		this.doc = new jsPDF({
			unit: 'pt',
			orientation: width > height ? 'landscape' : 'portrait',
			format: [width, height],
			putOnlyUsedFonts: true,
		});
		this.doc.setProperties({ title, author });
		// jsPDF accepts only its built-in list of language codes and ignores others.
		if (language)
			this.doc.setLanguage(language as Parameters<jsPDF['setLanguage']>[0]);
		this.#marginTop = points(marginTop);
		this.#marginRight = points(marginRight);
		this.#marginBottom = points(marginBottom);
		this.#marginLeft = points(marginLeft);
		this.#backgroundColor = convertColor(backgroundColor);
		this.#backgroundImage = backgroundImage;
	}

	/** @internal Register the bundled default Source Sans 3 faces. */
	async prepareDefaultFont(): Promise<void> {
		await this.prepareDeltaFallback(['normal', 'bold', 'italic', 'bolditalic']);
	}

	/** @internal Register only the bundled Delta fallback faces needed by a line. */
	async prepareDeltaFallback(
		styles: Iterable<keyof (typeof jspdfFontFaces)[FontPreset]>,
	): Promise<string> {
		const faces = jspdfFontFaces[this.#fontPreset];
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

	/**
	 * @description Register a font to be used in the PDF.
	 * @param {String} name Name of the font.
	 * @param {String} style Style of the font (normal / italic).
	 * @param {Array<String>} weights Weights of the font to be registered.
	 */
	async registerFont(
		name: string,
		style: string,
		weights: string[],
	): Promise<void> {
		for (const weight of weights) {
			const fontUrl = `/pdf/${name}-${weight}.ttf`;
			const response = await fetch(fontUrl);
			if (!response.ok)
				throw new Error(`Failed to load font ${fontUrl} (${response.status})`);
			const fontFile = await response.arrayBuffer();
			const fileName = `${name}-${weight}.ttf`;
			this.doc.addFileToVFS(fileName, new Uint8Array(fontFile).toBase64());
			this.doc.addFont(fileName, name, style, weight);
		}
	}

	/**
	 * @description get the width of a text in the given font size.
	 * @param {String} text Text to measure.
	 * @param {Number} fontSize Font size to use.
	 * @returns {Number} Width of the text in the given font size.
	 */
	getTextWidth(text: string, fontSize: number): number {
		this.doc.setFontSize(fontSize);
		return this.doc.getTextWidth(text);
	}

	/**
	 * @description get the height of a text in the given font size.
	 * @param {Number} fontSize Font size to use.
	 * @returns {Number} Height of the text in the given font size.
	 */
	getTextHeight(fontSize: number): number {
		return fontSize * 1.2;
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

	/** Render trusted SVG as vector PDF content, using browser SVG text measurement. */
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

	#loadNodeImageInfo(url: string): Promise<NodeImageInfo> {
		return cachedImage(this.#nodeImagePromises, url, async () => {
			const bytes = await loadImageBytes(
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
			const imageInfo = await this.#loadNodeImageInfo(url);
			return {
				width: imageInfo.width,
				height: imageInfo.height,
			};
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

	/**
	 * @description Render an image on the PDF.
	 * @param {String} url URL of the image to render.
	 * @param {String} format Format of the image in all caps.
	 * @param {Number} x x position of the image.
	 * @param {Number} y y position of the image.
	 * @param {Number} width width of the image.
	 * @param {Number} height height of the image.
	 * @returns {Promise<Renderer>} The renderer instance.
	 */
	async renderImage(
		url: string,
		format: string,
		x: number,
		y: number,
		width: number,
		height: number,
	): Promise<this> {
		if (!this.#hasBrowserImageSupport()) {
			const imageInfo = await this.#loadNodeImageInfo(url);
			this.doc.addImage(
				imageInfo.bytes,
				format || imageInfo.format,
				x,
				y,
				width,
				height,
				url,
				'FAST',
			);
			return this;
		}
		const bytes = await cachedImage(this.#browserImageBytes, url, () =>
			this.#prepareBrowserImage(url),
		);
		this.doc.addImage(bytes, format, x, y, width, height, url, 'FAST');
		return this;
	}

	/**
	 * @private
	 * @description Resolve async node state before pagination.
	 */
	async #prepareNodes(): Promise<void> {
		await this.#prepareHeader();
		if (this.#footerNode || !this.#footerHeightExplicit) {
			await this.#prepareFooter(
				this.#getFooter({ pageNumber: 1, totalPages: 1 }),
			);
		}
		if (this.#diagnostics.errors.length) return;
		await Promise.all(
			this.#nodes.map(
				(node) => node instanceof Node && node.prepareForRender(),
			),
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
		this.#inspect(node, 'footer', false, false, true);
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
	async #render(): Promise<void> {
		if (this.#hasRendered) {
			// Replace even partially painted pages, keeping registered fonts and document settings.
			const [width, height] = this.#pageSize;
			const count = this.doc.getNumberOfPages();
			this.doc.addPage(
				[width, height],
				width > height ? 'landscape' : 'portrait',
			);
			for (let i = count; i > 0; i--) this.doc.deletePage(i);
		}
		this.#hasRendered = true;
		this.#ignoredBodyNodes = new WeakSet();
		this.#owners.clear();
		checkGeometry(
			{
				marginTop: this.#marginTop,
				marginRight: this.#marginRight,
				marginBottom: this.#marginBottom,
				marginLeft: this.#marginLeft,
				headerHeight: this.#headerHeight,
				footerHeight: this.#footerHeight,
				headerGap: this.#headerMargin,
				footerGap: this.#footerMargin,
			},
			'renderer',
			this.#diagnostics.errors,
		);
		const body = this.#nodes.flatMap((node, i) =>
			node instanceof Node
				? this.#inspect(node, `body[${i}]`, true, false, true)
				: [],
		);
		const header = this.#headerNode
			? this.#inspect(this.#headerNode, 'header', false, false, true)
			: [];
		const end = this.#endOfDocumentNode
			? this.#inspect(
					this.#endOfDocumentNode,
					'endOfDocument',
					false,
					false,
					true,
				)
			: [];
		if (this.#diagnostics.errors.length) return;
		await this.#prepareNodes();
		if (this.#diagnostics.errors.length) return;
		const bodyHeight =
			this.doc.internal.pageSize.height - this.totalPageMargins;
		if (
			this.#nodes.some((node) => node instanceof Node) ||
			!this.#nodes.length ||
			this.#endOfDocumentNode
		)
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
		const pages = this.#splitPages();
		if (this.#diagnostics.errors.length) return;
		const lastPage = pages.at(-1);
		const lastPageIsEmpty = Array.isArray(lastPage) && lastPage.length === 0;
		const defaultHeaderHeight = this.#headerHeight;
		const defaultFooterHeight = this.#footerHeight;
		for (let i = 0; i < pages.length; i++) {
			const page = pages[i];
			const dimensions = Array.isArray(page) ? this.#pageSize : page.size;
			const [width, height] = dimensions;
			const size = this.doc.internal.pageSize;
			if (i > 0)
				this.doc.addPage(
					[width, height],
					width > height ? 'landscape' : 'portrait',
				);
			else if (dimensions !== this.#pageSize) {
				[size.width, size.height] = [width, height];
			}
			const context = { pageNumber: i + 1, totalPages: pages.length };
			let nodes: Node[];
			let explicitFooter: Node | null = null;
			if (Array.isArray(page)) {
				if (i > 0 && !Array.isArray(pages[i - 1])) await this.#prepareHeader();
				nodes = page;
			} else {
				await this.#prepareHeader();
				explicitFooter = this.#getFooter(context);
				await this.#prepareFooter(explicitFooter);
				if (this.#diagnostics.errors.length) return;
				const node =
					typeof page.content === 'function'
						? await page.content()
						: page.content;
				const entries = this.#inspect(
					node,
					`explicitPage[${i + 1}]`,
					false,
					true,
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
			this.doc.rect(
				0,
				0,
				this.doc.internal.pageSize.width,
				this.doc.internal.pageSize.height,
				'F',
			);
			if (this.#backgroundImage !== null) {
				await this.renderImage(
					this.#backgroundImage,
					'PNG',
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
					this.#marginLeft,
					currentY + node.flowOffset(previous),
					index === nodes.length - 1 &&
						i === pages.length - (lastPageIsEmpty ? 2 : 1),
					index === 0,
				);
				currentY += node.flowHeight + node.gapAfter(previous);
			}
			if (Array.isArray(page)) {
				explicitFooter = this.#getFooter(context);
				if (explicitFooter) {
					this.#inspect(explicitFooter, 'footer', false, false, true);
					if (this.#diagnostics.errors.length) return;
					await explicitFooter.prepareForRender();
				}
			}
			if (explicitFooter)
				this.#checkLayout(
					this.#inspect(
						explicitFooter,
						this.#footerNodeFactory ? `footer[${i + 1}]` : 'footer',
						false,
					),
					this.#footerHeight,
				);
			if (this.#diagnostics.errors.length) return;
			await this.#renderFooter(explicitFooter);
			this.#headerHeight = defaultHeaderHeight;
			this.#footerHeight = defaultFooterHeight;
		}
		if (this.#endOfDocumentNode) {
			if (this.#endOfDocumentBackground && lastPageIsEmpty) {
				const backgroundNode = new Node(this, {
					width: this.contentWidth,
					height: this.doc.internal.pageSize.height - this.totalPageMargins,
					...this.#endOfDocumentBackground,
				});
				await backgroundNode.render(this.#marginLeft, this.#bodyTop);
			}
			await this.#endOfDocumentNode.render(
				this.#marginLeft,
				this.doc.internal.pageSize.height -
					this.#occupiedHeight(this.#endOfDocumentNode) -
					this.bodyBottomSpace,
				true,
			);
		}
	}

	/** Available page width between the page margins, in points. */
	get contentWidth(): number {
		return (
			this.doc.internal.pageSize.width - this.#marginLeft - this.#marginRight
		);
	}

	get #bodyTop(): number {
		return this.#marginTop + this.#headerHeight + this.#headerMargin;
	}

	/** @internal Space reserved below the body, in PDF units. */
	get bodyBottomSpace(): number {
		return this.#marginBottom + this.#footerHeight + this.#footerMargin;
	}

	get totalPageMargins(): number {
		return this.#bodyTop + this.bodyBottomSpace;
	}

	#ignoredBodyNodes = new WeakSet<Node>();
	#diagnostics: RenderDiagnostics = { errors: [], warnings: [] };
	#owners = new Map<Node, string>();
	#inspect(
		node: Node,
		path: string,
		flow: boolean,
		singlePage = false,
		claim = false,
	) {
		return inspectLayout(
			node,
			path,
			flow,
			{ Column, Page, PageBreak },
			this.#diagnostics,
			this,
			singlePage,
			claim ? this.#owners : undefined,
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
			this.#diagnostics.warnings.push({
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
	#splitPages(): (Node[] | ExplicitPage)[] {
		const pageMargins = this.totalPageMargins;

		const pages: (Node[] | ExplicitPage)[] = [];
		let currentPageContent: Node[] = [];
		let currentPagePos = pageMargins;
		const nodes = [...this.#nodes];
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
		await this.#headerNode.render(this.#marginLeft, this.#marginTop, false);
	}

	/**
	 * @private
	 * @description Render the footer of the PDF.
	 */
	async #renderFooter(footerNode: Node | null): Promise<void> {
		if (!footerNode) return;
		const y =
			this.doc.internal.pageSize.height -
			(this.#footerHeight + this.#marginBottom);
		await footerNode.render(this.#marginLeft, y, false);
	}

	#getFooter(context: PageRenderContext): Node | null {
		return this.#footerNodeFactory?.(context) ?? this.#footerNode;
	}

	/**
	 * @description Save the PDF file.
	 * @param {String} name Name of the file to save. Without file ending.
	 * @param {Boolean} debug If true, the PDF will not be downloaded, but opened in a new tab instead.
	 */
	async save(
		name: string,
		debug = false,
	): Promise<{ diagnostics: RenderDiagnostics }> {
		const { pdf, diagnostics } = await this.toArrayBuffer();
		if (pdf) {
			if (debug) this.doc.output('dataurlnewwindow');
			else this.doc.save(`${name}.pdf`);
		}
		return { diagnostics };
	}

	/**
	 * @description Render and return the PDF document as an ArrayBuffer.
	 */
	#pending?: Promise<RenderResult>;
	toArrayBuffer(): Promise<RenderResult> {
		this.#pending ??= this.#renderResult().finally(() => {
			this.#pending = undefined;
		});
		return this.#pending;
	}

	async #renderResult(): Promise<RenderResult> {
		const diagnostics: RenderDiagnostics = { errors: [], warnings: [] };
		this.#diagnostics = diagnostics;
		let pdf: ArrayBuffer | null = null;
		try {
			await this.#render();
			if (!diagnostics.errors.length) pdf = this.doc.output('arraybuffer');
		} catch (error) {
			recordRenderFailure(diagnostics, error);
		}
		return { pdf, diagnostics };
	}

	/**
	 *
	 * @param {Node} node Node to use as a header.
	 * @returns {Renderer} The renderer instance
	 */
	setHeader(node: Node, options: HeaderOptions = {}): this {
		this.#headerNode = node;
		this.#headerHeightExplicit = options.height !== undefined;
		this.#headerHeight =
			options.height === undefined
				? this.#occupiedHeight(node)
				: points(options.height);
		this.#headerMargin = points(
			options.marginBottom ?? DEFAULT_DECORATION_MARGIN,
		);
		return this;
	}

	/**
	 *
	 * @param {Node|Function} nodeOrFactory Node to use as a footer or a callback to build a per-page footer.
	 * @returns {Renderer} The renderer instance
	 */
	setFooter(
		nodeOrFactory: Node | HeaderFooterNodeFactory,
		options: FooterOptions = {},
	): this {
		const isFactory = typeof nodeOrFactory === 'function';
		this.#footerHeightExplicit = options.height !== undefined;
		this.#footerNodeFactory = isFactory ? nodeOrFactory : null;
		this.#footerNode = isFactory ? null : nodeOrFactory;
		if (options.height !== undefined) {
			this.#footerHeight = points(options.height);
		} else if (isFactory) {
			const sampleNode = (nodeOrFactory as HeaderFooterNodeFactory)({
				pageNumber: 1,
				totalPages: 1,
			});
			this.#footerHeight = this.#occupiedHeight(sampleNode);
		} else {
			this.#footerHeight = this.#occupiedHeight(nodeOrFactory as Node);
		}
		this.#footerMargin = points(options.marginTop ?? DEFAULT_DECORATION_MARGIN);
		return this;
	}

	/**
	 * @description Set the node that should be rendered at the end of the document
	 * @param {Node} node Node to render at the end of the document.
	 * @param {Object} background Background settings for the node.
	 * @returns {Renderer} The renderer instance
	 */
	setEndOfDocument(node: Node, background?: EndOfDocumentBackground): this {
		this.#endOfDocumentNode = node;
		this.#endOfDocumentBackground = background;
		return this;
	}

	/**
	 * @description Add a node to the renderer.
	 * @param {Node} node Node to add
	 * @returns {Renderer} The renderer instance.
	 */
	addNode(node: Node): this {
		if (node instanceof Page) return this.addPage(node, node);
		this.#nodes.push(node);
		return this;
	}

	/** Add one unsplittable page. A content factory runs with that page's dimensions active. */
	addPage(content: PageContent, { size }: PageOptions = {}): this {
		this.#nodes.push({
			content,
			size: size === undefined ? this.#pageSize : pageDimensions(size),
		});
		return this;
	}
}
