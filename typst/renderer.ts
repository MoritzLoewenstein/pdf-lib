import { bundledFontFamily } from '../shared/font-assets.ts';
import type { Headings } from '../shared/headings.ts';
import { svgDimensions, svgSource } from '../shared/svg.ts';
import {
	type AutoLinkBehavior,
	type ColorInput,
	DEFAULT_DECORATION_MARGIN,
	DEFAULT_PAGE_INSET,
	type DocumentMetadata,
	type EndOfDocumentBackground,
	type FooterOptions,
	type HeaderOptions,
	type ListOptions,
	type PageInsets,
} from '../shared/types.ts';
import type { TypstRendererOptions } from './compiler.ts';
import { createCompiler, getDefaultCompiler } from './compiler.ts';
import { quoted, typstColor, typstImageAlt } from './delta-to-typst.ts';
import { flowGap, Node, PageBreak, SplittableColumn } from './nodes.ts';

type Orientation = 'portrait' | 'landscape';
export interface PageOptions {
	orientation?: Orientation;
}
export interface RendererOptions
	extends PageOptions,
		TypstRendererOptions,
		PageInsets,
		DocumentMetadata,
		ListOptions {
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
const pageBreak = '#pagebreak(weak: true)';

export class Renderer {
	private readonly options: RendererOptions;
	readonly #insets: Required<PageInsets>;
	#nodes: (Node | { content: PageContent; orientation: Orientation })[] = [];
	#header?: { node: Node; options: HeaderOptions };
	#footer?: { node: Footer; options: FooterOptions };
	#end?: { node: Node; background?: EndOfDocumentBackground };
	#assets = new Map<string, Promise<{ name: string; bytes: Uint8Array }>>();
	#assetId = 0;
	#fonts: (string | Uint8Array)[];
	#compiler?: ReturnType<typeof createCompiler>;
	#placement?: string[];
	#pending?: Promise<ArrayBuffer>;
	#explicitPageMargins?: number;
	lineHeightFactor = 1.2;
	/** Page geometry and line-height compatibility only; this is not a jsPDF instance. */
	doc = {
		internal: { pageSize: { width: 210, height: 297 } },
		setLineHeightFactor: (factor: number) => {
			this.lineHeightFactor = factor;
		},
	};

	constructor(options: RendererOptions = {}) {
		this.options = options;
		this.#insets = {
			insetTop: options.insetTop ?? DEFAULT_PAGE_INSET,
			insetRight: options.insetRight ?? DEFAULT_PAGE_INSET,
			insetBottom: options.insetBottom ?? DEFAULT_PAGE_INSET,
			insetLeft: options.insetLeft ?? DEFAULT_PAGE_INSET,
		};
		this.#fonts = [...(options.fonts ?? [])];
		this.#setOrientation(options.orientation ?? 'portrait');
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
	/** Available page width between the insets, in node design units. */
	get contentWidth(): number {
		return (
			this.fromPDFUnit(this.doc.internal.pageSize.width) -
			this.#insets.insetLeft -
			this.#insets.insetRight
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
			this.#insets.insetTop +
				this.#insets.insetBottom +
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
		return (value / 842) * 297;
	}
	fromPDFUnit(value: number) {
		return (value / 297) * 842;
	}
	toPt(value: number) {
		return (value * 72) / 25.4;
	}
	points(value: number) {
		return this.toPt(this.toPDFUnit(value));
	}
	length(value: number) {
		return `${this.toPDFUnit(value)}mm`;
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
		this.#nodes.push(node);
		return this;
	}
	addPage(
		content: PageContent,
		{ orientation = this.options.orientation ?? 'portrait' }: PageOptions = {},
	): this {
		this.#nodes.push({ content, orientation });
		return this;
	}
	setHeader(node: Node, options: HeaderOptions = {}): this {
		this.#header = { node, options };
		return this;
	}
	setFooter(node: Footer, options: FooterOptions = {}): this {
		this.#footer = { node, options };
		return this;
	}
	setEndOfDocument(node: Node, background?: EndOfDocumentBackground): this {
		this.#end = { node, background };
		return this;
	}

	#setOrientation(orientation: Orientation) {
		const { pageSize } = this.doc.internal;
		[pageSize.width, pageSize.height] =
			orientation === 'landscape' ? [297, 210] : [210, 297];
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
		altText?: string,
	) {
		const { name } = await this.#asset(source);
		return `#image(${quoted(name)}, width: ${width}, height: ${height}, fit: ${quoted(fit)}${typstImageAlt(altText)})`;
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

	async #decoration(node: Node) {
		await node.prepareForRender();
		if (
			[node, ...node.bodyDescendants].some((node) => node instanceof PageBreak)
		) {
			throw new Error(
				'PageBreak is only supported in document flow, not fixed pages or decorations.',
			);
		}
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
	/** @internal Used for native content without JavaScript height metrics. */
	isNativeEmpty(node: Node) {
		return this.#nativeEmptyNodes.has(node);
	}
	#omitEmptyBodyNode(node: Node): boolean {
		if (!node.emptyFlowBox) return false;
		if (!this.#ignoredBodyNodes.has(node)) {
			this.#ignoredBodyNodes.add(node);
			console.warn(
				`Skipping zero-height body node (${node.constructor.name}).`,
			);
		}
		return true;
	}

	async #render(): Promise<ArrayBuffer> {
		this.#ignoredBodyNodes = new WeakSet();
		this.#nativeEmptyNodes = new WeakSet();
		const defaultOrientation = this.options.orientation ?? 'portrait';
		const compiler = await this.#loadCompiler();
		const background = this.options.backgroundImage
			? await this.image(this.options.backgroundImage, '100%', '100%')
			: '';
		const sections: {
			orientation: Orientation;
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
					orientation: defaultOrientation,
					content: flow,
					explicit: false,
				});
			flow = [];
			sections.push({
				orientation: entry.orientation,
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
				orientation: defaultOrientation,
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
		const { insetTop, insetRight, insetBottom, insetLeft } = this.#insets;
		const left = this.length(insetLeft);
		const right = this.length(insetRight);
		const footerFactory =
			typeof this.#footer?.node === 'function' ? this.#footer.node : undefined;
		const decorations = new Map<
			Orientation,
			{ head: string; foot: string; top: number; bottom: number }
		>();
		for (const { orientation } of sections) {
			if (decorations.has(orientation)) continue;
			this.#setOrientation(orientation);
			const head = this.#header
				? await this.#decoration(this.#header.node)
				: '';
			const footNode =
				footerFactory?.({ pageNumber: 1, totalPages: 1 }) ?? this.#footer?.node;
			const foot =
				footNode instanceof Node ? await this.#decoration(footNode) : '';
			let top = this.#header?.options.height;
			let bottom = this.#footer?.options.height;
			if ((head && top === undefined) || (foot && bottom === undefined)) {
				const measure = (source: string) =>
					`measure(block(width: ${this.length(this.contentWidth)})[${source}]).height / 1mm`;
				const [sizes] = await compiler(
					`${prefix}#context [#metadata((${measure(head)}, ${measure(foot)})) <pdf-lib-decoration>]`,
					{ files: await this.#files() },
					'<pdf-lib-decoration>',
				);
				top ??= this.fromPDFUnit(sizes[0]);
				bottom ??= this.fromPDFUnit(sizes[1]);
			}
			decorations.set(orientation, {
				head,
				foot,
				top: insetTop + (top ?? 0) + this.#headerGap,
				bottom: insetBottom + (bottom ?? 0) + this.#footerGap,
			});
		}

		const templates = [];
		for (const [
			index,
			{ orientation, content, explicit },
		] of sections.entries()) {
			this.#setOrientation(orientation);
			const { head, foot, top, bottom } = decorations.get(orientation);
			const pageMargins = this.toPDFUnit(top + bottom);
			const nodes: Node[] = [];
			for (const entry of content) {
				if (typeof entry === 'function') {
					this.#explicitPageMargins = pageMargins;
					try {
						nodes.push(await entry());
					} finally {
						this.#explicitPageMargins = undefined;
					}
				} else {
					nodes.push(entry);
				}
			}
			const isLast = index === sections.length - 1;
			await Promise.all(nodes.map((node) => node.prepareForRender()));
			const descendants = nodes.flatMap((node) => node.bodyDescendants);
			if (
				explicit &&
				[...nodes, ...descendants].some((node) => node instanceof PageBreak)
			) {
				throw new Error(
					'PageBreak is only supported in document flow, not fixed pages or decorations.',
				);
			}
			const probes = [...new Set([...nodes, ...descendants])].filter(
				(node) => node.layoutContent === undefined,
			);
			if (probes.length) {
				const measurements = await Promise.all(
					probes.map(
						async (node) =>
							`measure(block(width: ${this.length(node.parent?.innerWidth ?? this.contentWidth)})[${await node.toTypst(false, false, undefined, 0, 0)}]).height / 1mm,`,
					),
				);
				const [heights] = await compiler<number[]>(
					`${prefix}#context [#metadata((${measurements.join('\n')})) <pdf-lib-body-heights>]`,
					{ files: await this.#files() },
					'<pdf-lib-body-heights>',
				);
				for (const [i, node] of probes.entries())
					if (heights[i] === 0) this.#nativeEmptyNodes.add(node);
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
				if (node instanceof PageBreak) {
					// A leading weak break inside #page would otherwise create a blank page.
					if (!node.skipIfEmpty || body.trim())
						body += `${await node.toTypst()}\n`;
					continue;
				}
				if (node.emptyFlowBox) {
					if (body.trim()) body += `${pageBreak}\n`;
					continue;
				}
				const last = isLast && i === lastIndex && !this.#end;
				const gap = flowGap(node, flow[i - 1], !explicit);
				const chunks =
					node instanceof SplittableColumn && !explicit
						? await node.fragments(last, 0, gap)
						: [await node.toTypst(last, false, undefined, 0, gap)];
				for (const [j, chunk] of chunks.entries()) {
					if (j && body.trim()) body += `${pageBreak}\n`;
					if (chunk instanceof PageBreak) {
						if (!chunk.skipIfEmpty || body.trim())
							body += `${await chunk.toTypst()}\n`;
					} else body += `\n${chunk}\n`;
				}
				if (node.breakPageAfter && !explicit) body += `${pageBreak}\n`;
			}
			if (isLast && this.#end) {
				await this.#end.node.prepareForRender();
				if (
					[this.#end.node, ...this.#end.node.bodyDescendants].some(
						(node) => node instanceof PageBreak,
					)
				) {
					throw new Error(
						'PageBreak is only supported in document flow, not fixed pages or decorations.',
					);
				}
				body += this.#end.background
					? await new Node(this, {
							width: this.contentWidth,
							fillLastPage: true,
							...this.#end.background,
						}).toTypst(
							true,
							false,
							`#v(1fr)\n${await this.#end.node.toTypst()}`,
						)
					: `#v(1fr)\n${await this.#end.node.toTypst()}`;
			}
			if (
				!explicit &&
				!body.trim() &&
				sections.length > 1 &&
				nodes.some((node) => node.hasFlowBreak)
			)
				continue;
			const footerText = footerFactory
				? `#context { if pdf-lib-footers.len() == 0 { [#metadata(${quoted(orientation)}) <pdf-lib-page>] } else { pdf-lib-footers.at(here().page() - 1) } }`
				: foot;
			if (explicit) {
				const { height } = this.doc.internal.pageSize;
				const available = height - pageMargins;
				const bodyWidth = this.toPDFUnit(this.contentWidth);
				const nodeWidth =
					typeof flow[0]?.settings.width === 'number' ? flow[0].width : 0;
				body = `#context {\n let body = [${body}]\n let size = measure(block(width: ${bodyWidth}mm)[#body])\n if size.height > ${available + 0.01}mm or ${nodeWidth} > ${this.fromPDFUnit(bodyWidth) + 0.01} { panic("Content does not fit on explicit ${orientation} page.") }\n block(breakable: false, body)\n}`;
			}
			const header = `#block(height: ${this.length(top)}, inset: (top: ${this.length(insetTop)}))[#align(top)[${head}]]`;
			const footer = `#block(height: ${this.length(bottom)}, inset: (bottom: ${this.length(insetBottom)}))[#align(bottom)[${footerText}]]`;
			templates.push(
				`#page(paper: "a4", flipped: ${orientation === 'landscape'}, margin: (left: ${left}, right: ${right}, top: ${this.length(top)}, bottom: ${this.length(bottom)}), fill: ${typstColor(this.options.backgroundColor) ?? 'white'}, background: [${background}], header-ascent: 0pt, footer-descent: 0pt, header: [${header}], footer: [${footer}])[\n${body}\n]`,
			);
		}
		const source = (footers: string[]) =>
			`${prefix}#let pdf-lib-footers = (${footers.map((footer) => `[${footer}],`).join('')})\n${templates.join('\n')}`;
		const footers: string[] = [];
		if (footerFactory) {
			const orientations: Orientation[] = await compiler(
				source([]),
				{ files: await this.#files() },
				'<pdf-lib-page>',
			);
			for (const [i, orientation] of orientations.entries()) {
				this.#setOrientation(orientation);
				footers.push(
					await this.#decoration(
						footerFactory({
							pageNumber: i + 1,
							totalPages: orientations.length,
						}),
					),
				);
			}
		}
		const pdf: Uint8Array = await compiler(source(footers), {
			files: await this.#files(),
		});
		return pdf.slice().buffer;
	}

	toArrayBuffer(): Promise<ArrayBuffer> {
		this.#pending ??= this.#render().finally(() => {
			this.#setOrientation(this.options.orientation ?? 'portrait');
			this.#pending = undefined;
		});
		return this.#pending;
	}

	async save(name: string, debug = false): Promise<void> {
		const pdf = await this.toArrayBuffer();
		if (typeof document === 'undefined') {
			const { writeFile } = await import('node:fs/promises');
			await writeFile(`${name}.pdf`, new Uint8Array(pdf));
			return;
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
	}
}
