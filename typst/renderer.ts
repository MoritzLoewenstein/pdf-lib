import { bundledFontFamily } from '../shared/font-assets.ts';
import type { Headings } from '../shared/headings.ts';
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
import {
	type Length,
	type PointSettings,
	pointSettings,
	points,
} from '../shared/length.ts';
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
import type { TypstRendererOptions } from './compiler.ts';
import { createCompiler, getDefaultCompiler } from './compiler.ts';
import { quoted, typstColor, typstImageAlt } from './delta-to-typst.ts';
import { Column, flowGap, Node, Page, PageBreak, Row, Text } from './nodes.ts';
import { GridLayout } from './table.ts';

export interface RendererOptions
	extends PageOptions,
		TypstRendererOptions,
		PageMargins,
		DocumentMetadata,
		ListOptions,
		CellDefaults {
	/** Base font size for text and scaled headings. Defaults to 12 pt. */
	fontSize?: Length;
	headings?: Headings;
	autoLinkBehavior?: AutoLinkBehavior;
	backgroundColor?: ColorInput;
	backgroundImage?: string | null;
}

interface PageRenderContext {
	pageNumber: number;
	totalPages: number;
}
type Footer = Node | ((context: PageRenderContext) => Node);
type PageContent = Node | (() => Node | Promise<Node>);

export class Renderer {
	private readonly options: RendererOptions;
	readonly #margins: Required<PointSettings<PageMargins, keyof PageMargins>>;
	readonly #pageSize: PageDimensions;
	#nodes: (Node | { content: PageContent; size: PageDimensions })[] = [];
	#header?: {
		node: Node;
		options: PointSettings<HeaderOptions, keyof HeaderOptions>;
	};
	#footer?: {
		node: Footer;
		options: PointSettings<FooterOptions, keyof FooterOptions>;
	};
	#end?: { node: Node; background?: EndOfDocumentBackground };
	#assets = new Map<string, Promise<{ name: string; bytes: Uint8Array }>>();
	#assetId = 0;
	#fonts: (string | Uint8Array)[];
	#compiler?: ReturnType<typeof createCompiler>;
	#placement?: string[];
	#pending?: Promise<RenderResult>;
	#diagnostics: RenderDiagnostics = { errors: [], warnings: [] };
	#explicitPageMargins?: number;
	readonly fontSize: number;
	lineHeightFactor = 1.2;
	/** Page geometry and line-height compatibility only; this is not a jsPDF instance. */
	doc = {
		internal: { pageSize: { width: 0, height: 0 } },
		setLineHeightFactor: (factor: number) => {
			this.lineHeightFactor = factor;
		},
	};

	constructor(options: RendererOptions = {}) {
		this.options = options;
		this.fontSize = points(options.fontSize ?? DEFAULT_FONT_SIZE);
		this.#margins = {
			marginTop: points(options.marginTop ?? DEFAULT_PAGE_MARGIN),
			marginRight: points(options.marginRight ?? DEFAULT_PAGE_MARGIN),
			marginBottom: points(options.marginBottom ?? DEFAULT_PAGE_MARGIN),
			marginLeft: points(options.marginLeft ?? DEFAULT_PAGE_MARGIN),
		};
		this.#fonts = [...(options.fonts ?? [])];
		this.#pageSize = pageDimensions(options.size);
		this.#setPageSize(this.#pageSize);
	}

	get language() {
		return this.options.language;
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
	/** Available page width between the page margins, in points. */
	get contentWidth(): number {
		return (
			this.fromPDFUnit(this.doc.internal.pageSize.width) -
			this.#margins.marginLeft -
			this.#margins.marginRight
		);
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
	/** Vertical page margins in millimeters, measured inside an addPage callback. */
	get totalPageMargins() {
		if (this.#explicitPageMargins !== undefined)
			return this.#explicitPageMargins;
		const header = this.#header;
		const footer = this.#footer;
		return this.toPDFUnit(
			this.#margins.marginTop +
				this.#margins.marginBottom +
				this.#headerGap +
				this.#footerGap +
				(header?.options.height ??
					this.fromPDFUnit(header?.node.totalHeight ?? 0)) +
				(footer?.options.height ??
					this.fromPDFUnit(
						footer?.node instanceof Node ? footer.node.totalHeight : 0,
					)),
		);
	}

	toPDFUnit(value: number) {
		return (value * 25.4) / 72;
	}
	fromPDFUnit(value: number) {
		return (value * 72) / 25.4;
	}
	toPt(value: number) {
		return (value * 72) / 25.4;
	}
	points(value: Length) {
		return points(value);
	}
	length(value: Length) {
		return `${points(value)}pt`;
	}
	getTextWidth(text: string, fontSize: number) {
		return ([...text].length * fontSize * 0.53 * 25.4) / 72;
	}
	getTextHeight(fontSize: number) {
		return this.toPDFUnit(fontSize) * this.lineHeightFactor;
	}
	fontFamily(name?: string) {
		return name || bundledFontFamily;
	}

	async registerFont(
		name: string,
		_style: string,
		weights: string[],
	): Promise<void> {
		const bytes = await Promise.all(
			weights.map(async (weight) => {
				const url = `/pdf/${name}-${weight}.ttf`;
				const response = await fetch(url);
				if (!response.ok)
					throw new Error(`Failed to load font ${url} (${response.status})`);
				return new Uint8Array(await response.arrayBuffer());
			}),
		);
		this.#fonts.push(...bytes);
		this.#compiler = undefined;
	}

	addNode(node: Node): this {
		if (node instanceof Page) return this.addPage(node, node);
		this.#nodes.push(node);
		return this;
	}
	addPage(content: PageContent, { size }: PageOptions = {}): this {
		this.#nodes.push({
			content,
			size: size === undefined ? this.#pageSize : pageDimensions(size),
		});
		return this;
	}
	setHeader(node: Node, options: HeaderOptions = {}): this {
		this.#header = {
			node,
			options: pointSettings(options, 'height', 'marginBottom'),
		};
		return this;
	}
	setFooter(node: Footer, options: FooterOptions = {}): this {
		this.#footer = {
			node,
			options: pointSettings(options, 'height', 'marginTop'),
		};
		return this;
	}
	setEndOfDocument(node: Node, background?: EndOfDocumentBackground): this {
		this.#end = { node, background };
		return this;
	}

	#setPageSize([width, height]: PageDimensions) {
		const { pageSize } = this.doc.internal;
		// Invert the millimeter-to-point factor so metric paper sizes round-trip.
		pageSize.width = width / (72 / 25.4);
		pageSize.height = height / (72 / 25.4);
	}

	#asset(source: string) {
		const existing = this.#assets.get(source);
		if (existing) return existing;
		const name = `assets/image-${this.#assetId++}`;
		const asset = (async () => {
			if (
				typeof window === 'undefined' &&
				typeof process !== 'undefined' &&
				process.versions?.node &&
				!/^(https?:|data:|blob:)/i.test(source)
			) {
				const { readFile } = await import('node:fs/promises');
				return {
					name,
					bytes: await readFile(
						source.startsWith('file:') ? new URL(source) : source,
					),
				};
			}
			const response = await fetch(source);
			if (!response.ok)
				throw new Error(
					`Failed to load PDF image (${response.status}): ${source}`,
				);
			return { name, bytes: new Uint8Array(await response.arrayBuffer()) };
		})();
		this.#assets.set(source, asset);
		asset.catch(() => this.#assets.delete(source));
		return asset;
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
		const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
		if (
			bytes.length >= 24 &&
			view.getUint32(0) === 0x89504e47 &&
			view.getUint32(4) === 0x0d0a1a0a
		) {
			return { width: view.getUint32(16), height: view.getUint32(20) };
		}
		if (bytes[0] === 0xff && bytes[1] === 0xd8) {
			let i = 2;
			while (i + 8 < bytes.length && bytes[i++] === 0xff) {
				while (bytes[i] === 0xff) i++;
				const marker = bytes[i++];
				if (marker === 0xda || marker === 0xd9 || i + 6 >= bytes.length) break;
				if (
					marker >= 0xc0 &&
					marker <= 0xcf &&
					![0xc4, 0xc8, 0xcc].includes(marker)
				) {
					return {
						width: view.getUint16(i + 5),
						height: view.getUint16(i + 3),
					};
				}
				const size = view.getUint16(i);
				if (size < 2) break;
				i += size;
			}
		}
		if (typeof createImageBitmap === 'function') {
			const bitmap = await createImageBitmap(new Blob([new Uint8Array(bytes)]));
			try {
				return { width: bitmap.width, height: bitmap.height };
			} finally {
				bitmap.close();
			}
		}
		throw new Error('Cannot determine image dimensions: expected PNG or JPEG.');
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
		return `#image(${quoted(name)}, width: ${width}, height: ${height}, fit: ${quoted(fit)}${typstImageAlt(alt)})`;
	}

	async renderImage(
		source: string,
		_format: string,
		x: number,
		y: number,
		width: number,
		height: number,
	): Promise<this> {
		const image = await this.image(source, `${width}mm`, `${height}mm`);
		this.#place(image, x, y);
		return this;
	}

	#place(source: string, x: number, y: number) {
		if (!this.#placement)
			throw new Error(
				'Absolute rendering is only available inside a Typst page decoration.',
			);
		this.#placement.push(
			x || y ? `#move(dx: ${x}mm, dy: ${y}mm)[${source}]` : source,
		);
	}

	/** @internal */
	async placeNode(node: Node, x: number, y: number, last: boolean) {
		node.renderedAtHeight =
			node.fixedHeight >= 0 ? node.fixedHeight : node.height;
		this.#place(await node.toTypst(last), x, y);
	}

	async #decoration(node: Node, path: string, prefix: string) {
		const entries = this.#inspect(node, path, false, false, true);
		if (this.#diagnostics.errors.length) return '';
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

	#loadCompiler() {
		const { wasmUrl, fontPreset } = this.options;
		if (!wasmUrl && !this.#fonts.length) return getDefaultCompiler(fontPreset);
		this.#compiler ??= createCompiler({
			wasmUrl,
			fontPreset,
			fonts: this.#fonts,
		}).catch((error) => {
			this.#compiler = undefined;
			throw error;
		});
		return this.#compiler;
	}

	#ignoredBodyNodes = new WeakSet<Node>();
	#nativeEmptyNodes = new WeakSet<Node>();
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

	async #checkLayout(
		entries: ReturnType<typeof inspectLayout<Node>>,
		height: number,
		prefix: string,
	) {
		const limits = heightLimits(entries, height, (n) => this.toPDFUnit(n));
		for (const entry of limits) {
			if (entry.breakable) checkHeight(entry, 0, this.#diagnostics.errors);
		}
		const probes = limits.filter(
			({ node, breakable }) =>
				!breakable ||
				node.layoutContent === undefined ||
				node.settings.width === 'fit-content',
		);
		const measurements = await Promise.all(
			probes.map(async ({ node, parent }) => {
				const source = await node.toTypst(false, false, undefined, 0, 0, true);
				return `{
				let size = measure(block(width: ${this.length(Math.max(0, parent?.innerWidth ?? this.contentWidth))})[${source}])
				let natural-width = ${node.settings.width === 'fit-content' ? `measure([${source}]).width / 1mm` : '0'}
				(size.height / 1mm, natural-width)
			},`;
			}),
		);
		const gridProbes = await Promise.all(
			limits
				.filter(({ node }) => node instanceof GridLayout)
				.map(async (entry) => ({
					...entry,
					checks: await (entry.node as GridLayout).fitProbes(entry.breakable),
				})),
		);
		const lines = limits.flatMap((entry) => {
			const source =
				entry.breakable && entry.node instanceof Text && entry.node.lineProbe();
			return source ? [{ ...entry, source }] : [];
		});
		const widths = new Map<Node, number>();
		if (measurements.length || gridProbes.length || lines.length) {
			const compiler = await this.#loadCompiler();
			const gridMeasurements = gridProbes.map(
				({ checks }) =>
					`(${checks.map(({ measure }) => `${measure},`).join('\n')}),`,
			);
			const lineMeasurements = lines.map(
				({ source }) => `measure([${source}]).height / 1mm,`,
			);
			const [[sizes, gridSizes, lineHeights]] = await compiler<
				[[number, number][], number[][], number[]]
			>(
				`${prefix}#context [#metadata(((${measurements.join('\n')}), (${gridMeasurements.join('\n')}), (${lineMeasurements.join('\n')}))) <pdf-lib-body-sizes>]`,
				{ files: await this.#files() },
				'<pdf-lib-body-sizes>',
			);
			for (const [i, entry] of lines.entries()) {
				checkHeight(
					{ ...entry, breakable: false },
					lineHeights[i] + this.toPDFUnit(entry.node.totalInsetY),
					this.#diagnostics.errors,
				);
			}
			for (const [i, entry] of probes.entries()) {
				const { node } = entry;
				const [height, width] = sizes[i];
				if (node.layoutContent === undefined && height === 0)
					this.#nativeEmptyNodes.add(node);
				if (node.settings.width === 'fit-content')
					widths.set(node, this.fromPDFUnit(width) - 0.01);
				if (!entry.breakable)
					checkHeight(entry, height, this.#diagnostics.errors);
			}
			for (const [i, { path, limit, checks }] of gridProbes.entries()) {
				const exceeded = checks.find(
					(check, j) => gridSizes[i][j] > (check.limit ?? limit) + 0.01,
				);
				if (exceeded) {
					this.#diagnostics.errors.push({
						code: exceeded.code,
						path,
						message: exceeded.message,
					});
				}
			}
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

	async #render(): Promise<ArrayBuffer | null> {
		this.#ignoredBodyNodes = new WeakSet();
		this.#nativeEmptyNodes = new WeakSet();
		this.#owners.clear();
		checkGeometry(
			{
				...this.#margins,
				headerHeight: this.#header?.options.height,
				footerHeight: this.#footer?.options.height,
				headerGap: this.#headerGap,
				footerGap: this.#footerGap,
			},
			'renderer',
			this.#diagnostics.errors,
		);
		for (const [i, entry] of this.#nodes.entries()) {
			if (entry instanceof Node)
				this.#inspect(entry, `body[${i}]`, true, false, true);
			else if (entry.content instanceof Node)
				this.#inspect(
					entry.content,
					`explicitPage[${i + 1}]`,
					false,
					true,
					true,
				);
		}
		if (this.#header)
			this.#inspect(this.#header.node, 'header', false, false, true);
		if (this.#footer?.node instanceof Node)
			this.#inspect(this.#footer.node, 'footer', false, false, true);
		if (this.#end)
			this.#inspect(this.#end.node, 'endOfDocument', false, false, true);
		if (this.#diagnostics.errors.length) return null;
		const compiler = await this.#loadCompiler();
		const background = this.options.backgroundImage
			? await this.image(this.options.backgroundImage, '100%', '100%')
			: '';
		const sections: {
			size: PageDimensions;
			content: PageContent[];
			explicit: boolean;
		}[] = [];
		let flow: Node[] = [];
		for (const entry of this.#nodes) {
			if (entry instanceof Node) {
				flow.push(entry);
				continue;
			}
			if (flow.length)
				sections.push({
					size: this.#pageSize,
					content: flow,
					explicit: false,
				});
			flow = [];
			sections.push({
				size: entry.size,
				content: [entry.content],
				explicit: true,
			});
		}
		if (
			flow.length ||
			!sections.length ||
			(this.#end && sections.at(-1).explicit)
		) {
			sections.push({
				size: this.#pageSize,
				content: flow,
				explicit: false,
			});
		}

		const { title, author } = this.options;
		const metadata = [
			title === undefined ? '' : `title: text(${quoted(title)})`,
			author === undefined ? '' : `author: ${quoted(author)}`,
		].filter(Boolean);
		const prefix = `${metadata.length ? `#set document(${metadata.join(', ')})\n` : ''}#set text(font: ${quoted(bundledFontFamily)}, top-edge: "ascender", bottom-edge: "descender"${this.language ? `, lang: ${quoted(this.language)}` : ''})\n#set block(spacing: 0pt)\n`;
		const { marginTop, marginRight, marginBottom, marginLeft } = this.#margins;
		const left = this.length(marginLeft);
		const right = this.length(marginRight);
		const footerFactory =
			typeof this.#footer?.node === 'function' ? this.#footer.node : undefined;
		const measureDecorations = async (sources: string[]) => {
			const measures = sources.map(
				(source) =>
					`measure(block(width: ${this.length(this.contentWidth)})[${source}]).height / 1mm,`,
			);
			const [sizes] = await compiler<number[]>(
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
			if (height > this.toPDFUnit(reserved) + 0.01)
				this.#diagnostics.errors.push({
					code: 'vertical-overflow',
					path,
					message: `${path} needs ${height.toFixed(2)} mm; reserved height is ${this.toPDFUnit(reserved).toFixed(2)} mm.${path.startsWith('footer[') ? ' Set an explicit footer height that fits all pages.' : ''}`,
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
		for (const { size } of sections) {
			const key = size.join(',');
			if (decorations.has(key)) continue;
			this.#setPageSize(size);
			const head = this.#header
				? await this.#decoration(this.#header.node, 'header', prefix)
				: '';
			const footNode =
				footerFactory?.({ pageNumber: 1, totalPages: 1 }) ?? this.#footer?.node;
			const foot =
				footNode instanceof Node
					? await this.#decoration(footNode, 'footer', prefix)
					: '';
			if (this.#diagnostics.errors.length) return null;
			const [headHeight, footHeight] =
				head || foot ? await measureDecorations([head, foot]) : [0, 0];
			const top = this.#header?.options.height ?? this.fromPDFUnit(headHeight);
			const bottom =
				this.#footer?.options.height ?? this.fromPDFUnit(footHeight);
			checkDecorationHeight(headHeight, top, 'header');
			if (!footerFactory) checkDecorationHeight(footHeight, bottom, 'footer');
			decorations.set(key, {
				size,
				head,
				foot,
				top: marginTop + (top ?? 0) + this.#headerGap,
				bottom: marginBottom + (bottom ?? 0) + this.#footerGap,
			});
		}

		const templates = [];
		for (const [index, { size, content, explicit }] of sections.entries()) {
			const key = size.join(',');
			this.#setPageSize(size);
			const { head, foot, top, bottom } = decorations.get(key);
			const pageMargins = this.toPDFUnit(top + bottom);
			const bodyHeight = this.doc.internal.pageSize.height - pageMargins;
			checkPageBody(
				this.contentWidth,
				bodyHeight,
				`section[${index}]`,
				this.#diagnostics.errors,
			);
			if (this.#diagnostics.errors.length) return null;
			const nodes: Node[] = [];
			for (const entry of content) {
				if (typeof entry === 'function') {
					this.#explicitPageMargins = pageMargins;
					try {
						const node = await entry();
						this.#inspect(node, `pageFactory[${index}]`, false, true, true);
						nodes.push(node);
					} finally {
						this.#explicitPageMargins = undefined;
					}
				} else {
					nodes.push(entry);
				}
			}
			const isLast = index === sections.length - 1;
			const layout = nodes.flatMap((node, i) =>
				this.#inspect(
					node,
					explicit ? `explicitPage[${index + 1}]` : `body[${index}][${i}]`,
					!explicit,
					explicit,
				),
			);
			if (this.#diagnostics.errors.length) return null;
			await Promise.all(nodes.map((node) => node.prepareForRender()));
			const descendants = nodes.flatMap((node) => node.bodyDescendants);
			await this.#checkLayout(layout, bodyHeight, prefix);
			if (this.#diagnostics.errors.length) return null;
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
					this.#inspect(this.#end.node, 'endOfDocument', false),
					bodyHeight,
					prefix,
				);
				if (this.#diagnostics.errors.length) return null;
				const end = await this.#end.node.toTypst();
				const decorated = this.#end.background
					? await new Node(this, {
							width: this.contentWidth,
							...this.#end.background,
						}).toTypst(false, false, end)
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
			const footerText = footerFactory
				? `#context { if pdf-lib-footers.len() == 0 { [#metadata(${quoted(key)}) <pdf-lib-page>] } else { pdf-lib-footers.at(here().page() - 1) } }`
				: foot;
			if (explicit) body = `#block(breakable: false)[${body}]`;
			const header = `#block(height: ${this.length(top)}, inset: (top: ${this.length(marginTop)}))[#align(top)[${head}]]`;
			const footer = `#block(height: ${this.length(bottom)}, inset: (bottom: ${this.length(marginBottom)}))[#align(bottom)[${footerText}]]`;
			templates.push(
				`#page(width: ${this.length(size[0])}, height: ${this.length(size[1])}, margin: (left: ${left}, right: ${right}, top: ${this.length(top)}, bottom: ${this.length(bottom)}), fill: ${typstColor(this.options.backgroundColor) ?? 'white'}, background: [${background}], header-ascent: 0pt, footer-descent: 0pt, header: [${header}], footer: [${footer}])[\n${body}\n]`,
			);
		}
		const source = (footers: string[]) =>
			`${prefix}#let pdf-lib-footers = (${footers.map((footer) => `[${footer}],`).join('')})\n${templates.join('\n')}`;
		const footers: string[] = [];
		if (footerFactory) {
			const pageKeys = await compiler<string>(
				source([]),
				{ files: await this.#files() },
				'<pdf-lib-page>',
			);
			for (const [i, key] of pageKeys.entries()) {
				this.#setPageSize(decorations.get(key).size);
				footers.push(
					await this.#decoration(
						footerFactory({
							pageNumber: i + 1,
							totalPages: pageKeys.length,
						}),
						'footer',
						prefix,
					),
				);
				if (this.#diagnostics.errors.length) return null;
			}
			for (const key of new Set(pageKeys)) {
				const { size, bottom } = decorations.get(key);
				this.#setPageSize(size);
				const pages = pageKeys.flatMap((value, i) =>
					value === key ? [i] : [],
				);
				const heights = await measureDecorations(pages.map((i) => footers[i]));
				const reserved = bottom - marginBottom - this.#footerGap;
				for (const [i, page] of pages.entries())
					checkDecorationHeight(heights[i], reserved, `footer[${page + 1}]`);
			}
		}
		if (this.#diagnostics.errors.length) return null;
		const pdf: Uint8Array = await compiler(source(footers), {
			files: await this.#files(),
		});
		return pdf.slice().buffer;
	}

	toArrayBuffer(): Promise<RenderResult> {
		this.#pending ??= this.#renderResult().finally(() => {
			this.#setPageSize(this.#pageSize);
			this.#pending = undefined;
		});
		return this.#pending;
	}
	async #renderResult(): Promise<RenderResult> {
		const diagnostics: RenderDiagnostics = { errors: [], warnings: [] };
		this.#diagnostics = diagnostics;
		let pdf: ArrayBuffer | null = null;
		try {
			pdf = await this.#render();
		} catch (error) {
			recordRenderFailure(diagnostics, error);
		}
		return { pdf, diagnostics };
	}

	async save(
		name: string,
		debug = false,
	): Promise<{ diagnostics: RenderDiagnostics }> {
		const { pdf, diagnostics } = await this.toArrayBuffer();
		if (!pdf) return { diagnostics };
		if (typeof document === 'undefined') {
			const { writeFile } = await import('node:fs/promises');
			await writeFile(`${name}.pdf`, new Uint8Array(pdf));
			return { diagnostics };
		}
		const url = URL.createObjectURL(
			new Blob([pdf], { type: 'application/pdf' }),
		);
		if (debug) window.open(url, '_blank', 'noopener');
		else {
			const link = document.createElement('a');
			link.href = url;
			link.download = `${name}.pdf`;
			link.click();
		}
		setTimeout(() => URL.revokeObjectURL(url), 60_000);
		return { diagnostics };
	}
}
