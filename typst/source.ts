import { cachedResource, isRemote } from '../shared/download.ts';
import { prepareRow } from '../shared/flex.ts';
import { bundledFontFamily, defaultFontPreset } from '../shared/font-preset.ts';
import { loadFont } from '../shared/font-source.ts';
import { alignment } from '../shared/node-settings.ts';
import type { Node as AuthoredNode } from '../shared/nodes.ts';
import type { FontFaceOptions } from '../shared/types.ts';
import { type ImageSizeCall, LabelBatch } from './computations.ts';
import { quoted, typstColor } from './delta-to-typst.ts';
import { prepareDirectRow } from './direct-grid.ts';
import {
	imageDimensions,
	type RendererOptions,
	TypstDocument,
} from './document.ts';
import { Column, Node, Row, Text } from './nodes.ts';
import { flexSource } from './remote-flex.ts';
import * as remote from './remote-layout.ts';
import { GridBase, shareable } from './table.ts';
import { LayoutTemplates } from './templates.ts';

export class SourceDocument extends TypstDocument {
	protected override get nativeNodes() {
		return !!this.options.direct;
	}

	readonly #delegateResources: boolean;
	#paths = new Map<string, string>();
	#resources: Record<string, string> = {};
	#imageSizes: Record<string, ImageSizeCall> = {};
	#files: Record<string, Uint8Array> = {};
	#fonts: (string | Uint8Array)[] = [];
	#aliases = new Map<string, number>();
	#uploads = new Map<string, Promise<Uint8Array>>();

	constructor(options: RendererOptions & { delegateResources?: boolean }) {
		super(options, remote.GridLayout, remote);
		this.#delegateResources = options.delegateResources ?? false;
	}

	#delegate(source: string) {
		if (source.startsWith('key-file:')) return source;
		if (!this.#delegateResources || !isRemote(source)) return;
		const url = new URL(source, globalThis.location?.href);
		if (!url.username && !url.password && url.protocol === 'https:') {
			url.hash = '';
			return url.href;
		}
	}

	addFont(
		source: string | Uint8Array,
		{ fontFamily }: { fontFamily?: string } = {},
	) {
		const key =
			typeof source === 'string' ? (this.#delegate(source) ?? source) : source;
		let index = this.#fonts.indexOf(key);
		if (index < 0) index = this.#fonts.push(key) - 1;
		if (fontFamily) this.#aliases.set(fontFamily, index);
		// Until the worker inspects the fonts even a preset family may be overridden.
		this.bundledFamilyOverridden = true;
	}

	protected get hasCustomFonts() {
		return this.#fonts.length > 0;
	}
	protected get baseFamily() {
		// Empty means the first registered family, whose name only the worker knows.
		return this.hasCustomFonts
			? ''
			: this.styles !== 'none'
				? bundledFontFamily
				: undefined;
	}
	hasFontFamily(name: string) {
		return this.hasCustomFonts || this.isBundledFont(name);
	}
	fontFamily(name?: string, face?: FontFaceOptions) {
		this.requireStyle(face?.fontStyle ?? 'normal');
		if (!this.hasCustomFonts && !this.useBundledFonts)
			throw new Error('Register a font with addFont() before rendering text.');
		if (this.preparingDirect && this.hasCustomFonts) {
			const index = name ? this.#aliases.get(name) : 0;
			if (index !== undefined) return `\0font:${index}`;
		}
		return name ?? this.baseFamily ?? bundledFontFamily;
	}
	override readonly fontExpression = (name: string) => {
		const index =
			name === '' && this.hasCustomFonts ? 0 : this.#aliases.get(name);
		return index === undefined
			? quoted(name)
			: `pdf-lib-computed.fonts.at(${index})`;
	};

	async #fontFiles() {
		const uploads: Promise<Uint8Array>[] = [];
		const fonts = this.#fonts.map((source) => {
			if (typeof source !== 'string')
				return { upload: uploads.push(Promise.resolve(source)) - 1 };
			const url = this.#delegate(source);
			if (url) return { url };
			const bytes = cachedResource(this.#uploads, source, () =>
				loadFont(source, this.downloads),
			);
			return { upload: uploads.push(bytes) - 1 };
		});
		return { fonts, uploads: await Promise.all(uploads) };
	}

	override async preloadImage(source: string) {
		if (!this.#delegate(source)) await super.preloadImage(source);
	}
	override async imagePath(source: string) {
		const url = this.#delegate(source);
		if (url) {
			let path = this.#paths.get(url);
			if (!path) {
				path = `assets/image-${this.assetId++}`;
				this.#paths.set(url, path);
			}
			this.#resources[path] = url;
			// An uninspected SVG may contain styled text.
			if (!/\.(?:png|jpe?g|webp|gif)$/i.test(new URL(url).pathname))
				this.requireStyle('both');
			return path;
		}
		const { name, bytes } = await this.asset(source);
		this.#files[name] = bytes;
		return name;
	}

	override async backgroundDimensions(source: string) {
		const path = await this.imagePath(source);
		this.#imageSizes[path] = { op: 'image_size', args: { path } };
		const size = `pdf-lib-computed.at(${quoted(path)}).at(0)`;
		return {
			width: `(${size}.width * 1pt)`,
			ratio: `(${size}.width / ${size}.height)`,
		};
	}

	#dimensions = new Map<string, Promise<ReturnType<typeof imageDimensions>>>();

	override async getSvgDimensions(source: string) {
		if (source.startsWith('key-file:'))
			throw new Error('Use fixed dimensions for saved SVG files.');
		return super.getSvgDimensions(source);
	}

	getImageDimensions(
		source: string,
		{ byteRange = !!this.#delegate(source) } = {},
	) {
		if (source.startsWith('key-file:'))
			throw new Error('Supply image info or fixed dimensions for saved files.');
		if (!byteRange || !isRemote(source) || this.assets.has(source))
			return super.getImageDimensions(source);
		return cachedResource(this.#dimensions, source, async () => {
			const request = this.downloads.fetch ?? globalThis.fetch;
			const response = await request(source, {
				headers: { Range: 'bytes=0-4095' },
			});
			if (response.status === 416) return super.getImageDimensions(source);
			if (!response.ok)
				throw new Error(
					`Failed to load PDF image (${response.status}): ${source}`,
				);
			const bytes = new Uint8Array(await response.arrayBuffer());
			// A server can ignore Range, or the entire image can fit in the range.
			if (
				response.status === 200 ||
				response.headers.get('Content-Range') ===
					`bytes 0-${bytes.length - 1}/${bytes.length}`
			) {
				return imageDimensions((await this.asset(source, bytes)).bytes);
			}
			try {
				return imageDimensions(bytes);
			} catch {
				// A JPEG frame can follow a large EXIF thumbnail or color profile.
				return super.getImageDimensions(source);
			}
		});
	}

	async prepareColumn(column: Column) {
		column.dynamicWidth ||= column.settings.width === 'fit-content';
		await Promise.all(
			column.layoutChildren.map((node) => {
				if (
					column.settings.width !== 'fit-content' &&
					alignment(column.settings.alignItems, node.settings.alignSelf) ===
						'stretch'
				)
					node.settings.width = column.dynamicWidth
						? '100%'
						: Math.min(column.innerWidth, node.maxWidth);
				if (column.dynamicWidth) node.dynamicWidth = true;
				return node.prepareForRender();
			}),
		);
	}
	async prepareRow(row: Row) {
		if (this.preparingDirect) return prepareDirectRow(row);
		row.cellStack = remote.cellStack(row);
		if (row.cellStack) return;
		row.flexLabelHeight = remote.flexLabelHeight(row);
		if (row.flexLabelHeight) return;
		// Only intrinsic siblings need the worker's widths before distributing space.
		if (
			!row.dynamicWidth &&
			row.settings.width !== 'fit-content' &&
			!(row.remoteFit && row.settings.flexWrap === 'wrap') &&
			row.nodes.every(({ settings: s, insets }) => {
				if (s.width === 'auto') return false;
				// Keep the worker's overflow check for zero-basis items with an inset.
				if (s.flexGrow && !s.flexBasis && (insets.left || insets.right))
					return false;
				return (
					s.width !== 'fit-content' || s.flexGrow || s.flexBasis !== undefined
				);
			})
		) {
			await prepareRow(row.nodes, row, row.settings, Node);
			if (row.remoteFit) row.nativeFlex = true;
			else row.wrap();
			return;
		}
		if (
			row.remoteFit ||
			row.dynamicWidth ||
			row.settings.width === 'fit-content' ||
			row.settings.flexWrap === 'wrap' ||
			row.nodes.some(
				({ settings: s }) =>
					s.flexGrow || s.flexBasis !== undefined || s.width === undefined,
			)
		) {
			row.textGrid = remote.textGrid(row);
			if (row.textGrid) return;
			row.nativeFlex = true;
			if (row.settings.width === 'fit-content') row.dynamicWidth = true;
			await Promise.all(
				row.nodes.map((node) => {
					const s = node.settings;
					if (s.width === undefined && s.flexBasis === undefined)
						s.flexGrow ??= 1;
					if (
						(s.flexGrow || s.flexBasis !== undefined) &&
						s.width === 'fit-content'
					) {
						s.flexBasis ??= 0;
						s.width = '100%';
					}
					// A definite track can prepare its subtree without a layout callback.
					node.dynamicWidth =
						!!s.flexGrow ||
						s.flexBasis !== undefined ||
						typeof s.width !== 'number' ||
						typeof s.maxWidth === 'string';
					return node.prepareForRender();
				}),
			);
			return;
		}
		await Promise.all(row.nodes.map((node) => node.prepareForRender()));
	}

	/** @internal Generate standalone source without running the local preflight. */
	async source(firstFooter?: AuthoredNode) {
		this.diagnostics = { errors: [], warnings: [] };
		try {
			return await this.renderWithDecorations(
				this.diagnostics,
				{ renderPasses: 0, passes: [] },
				async (header, footer) => {
					this.#files = {};
					this.#resources = {};
					this.#imageSizes = {};
					const labels = new LabelBatch(this);
					// The native probe uses Typst's default English language.
					if (!this.lang || this.lang === 'en') this.labels = labels;
					const prepared = await this.prepare(header, footer, firstFooter);
					if (!prepared) throw new Error(this.diagnostics.errors[0].message);
					if ('direct' in prepared)
						return {
							direct: prepared.direct,
							resources: this.#resources,
							files: this.#files,
							...(await this.#fontFiles()),
							fontPreset: this.options.fontPreset ?? defaultFontPreset,
							styles: this.styles,
						};
					const { sections, background, documentSettings, pdfStandard } =
						prepared;
					const pages = [];
					for (const [
						index,
						{ size, nodes, explicit, factory, layout },
					] of sections.entries()) {
						this.activePageSize = size;
						if (this.contentWidth <= 0)
							throw new RangeError(
								'Page margins must leave a positive content width.',
							);
						if (factory) {
							const node = await factory();
							this.inspect(node, `pageFactory[${index}]`, 'page');
							nodes.push(node);
						}
						if (this.diagnostics.errors.length)
							throw new Error(this.diagnostics.errors[0].message);
						const templates = new LayoutTemplates();
						const grids: GridBase[] = [];
						for (const { node, breakable, parent } of layout) {
							if (node.settings.backgroundImage)
								node.paintTemplates = templates;
							if (node instanceof GridBase) grids.push(node);
							if (
								!parent &&
								(node instanceof Column || node instanceof Row) &&
								(shareable(node) ||
									(node.constructor === Column &&
										node.layoutChildren.every((child) =>
											child instanceof GridBase
												? !child.layoutChildren.length
												: shareable(child),
										)))
							)
								node.templates = templates;
							if (
								!this.lang &&
								node instanceof Text &&
								node.plainLabel &&
								!node.settings.pageParts
							)
								node.fontBox = node.lineAdvance - node.leading;
							if (!breakable || !(node instanceof Row)) continue;
							if (
								node.nodes.every(
									(child) => child.fixedHeight >= 0 && !child.settings.href,
								)
							)
								continue;
							const cells = node.nodes.map((child) =>
								node.needsCellHeight(child),
							);
							if (cells.includes(true)) node.remoteFit = cells;
						}
						await Promise.all(nodes.map((node) => node.prepareForRender()));
						GridBase.shareCells(grids, templates);
						const last = index === sections.length - 1;
						let body = await this.body(nodes, explicit, last);
						body = templates.definitions.join('') + body;
						if (last && this.placedEnd) {
							await this.placedEnd.prepareForRender();
							body += await this.closing(this.placedEnd);
						}
						if (
							!explicit &&
							!body.trim() &&
							sections.length > 1 &&
							nodes.some((node) => node.hasFlowBreak)
						)
							continue;
						if (explicit)
							body = `#{
	let sheet = block(breakable: false)[${body}]
	assert(measure(sheet, width: ${this.contentWidth}pt).height <= ${this.pageHeight + 0.01}pt - above - below, message: "vertical-overflow: explicit page ${index + 1}")
	sheet
}`;
						pages.push(await this.#sourcePage(body, background, firstFooter));
					}
					const standard = pdfStandard ? '#set pdf(standard: "ua-1")\n' : '';
					const grids = remote.gridSource(labels);
					const computations = { ...labels.calls, ...this.#imageSizes };
					const computed =
						this.hasCustomFonts || Object.keys(computations).length
							? '#let pdf-lib-computed = json("computed.json")\n'
							: '';
					return {
						computations,
						source: `${standard}${documentSettings}${computed}${this.textDefaults}#let pdf-lib-final = true\n${grids}${pages.some((page) => /pdf-lib-(lines|row)\(/.test(page)) ? flexSource : ''}${pages.join('\n')}`,
						files: this.#files,
						resources: this.#resources,
						...(await this.#fontFiles()),
						fontPreset: this.options.fontPreset ?? defaultFontPreset,
						styles: this.styles,
					};
				},
			);
		} finally {
			this.labels = undefined;
			this.activePageSize = this.pageSize;
		}
	}

	async #sourcePage(
		body: string,
		background: string,
		firstFooter?: AuthoredNode,
	) {
		const { marginTop, marginRight, marginBottom, marginLeft } = this.margins;
		const slot = async (
			name: string,
			node?: NonNullable<typeof this.header>['node'],
		) => {
			if (!node) return { source: '', height: '0pt' };
			const layout = this.placeDecoration(node, true);
			if (typeof layout === 'function')
				throw new TypeError(
					'Use single-line horizontal page fields inside decorations.',
				);
			this.inspect(layout, 'decoration');
			if (this.diagnostics.errors.length)
				throw new Error(this.diagnostics.errors[0].message);
			await layout.prepareForRender();
			const source = await layout.toTypst();
			const measured =
				layout instanceof Text &&
				layout.plainText &&
				remote.labelSize(layout, true);
			return {
				source,
				height: measured
					? measured.points('height')
					: `measure(block(width: ${this.contentWidth}pt, ${name})).height`,
			};
		};
		const { source: head, height: headerHeight } = await slot(
			'head',
			this.header?.node,
		);
		const { source: foot, height: regularHeight } = await slot(
			'foot',
			this.footer?.node,
		);
		const { source: first, height: firstHeight } = await slot(
			'first',
			firstFooter,
		);
		const top = this.placedHeader?.options.height;
		const bottom = this.placedFooter?.options.height;
		const footerHeight = firstFooter
			? `calc.max(${firstHeight}, ${regularHeight})`
			: regularHeight;
		return `#context {
	let head = [${head}]
	let foot = [${foot}]
	let first = [${first}]
	${top === undefined ? '' : `assert(${headerHeight} <= ${top + 0.01}pt, message: "Header exceeds reserved height")`}
	${bottom === undefined ? '' : `assert(${footerHeight} <= ${bottom + 0.01}pt, message: "Footer exceeds reserved height")`}
	let above = ${marginTop + this.placedHeaderGap}pt + ${top === undefined ? headerHeight : this.length(top)}
	let below = ${marginBottom + this.placedFooterGap}pt + ${bottom === undefined ? footerHeight : this.length(bottom)}
	assert(above + below < ${this.pageHeight}pt, message: "Page decorations leave no body space")
	page(width: ${this.pageWidth}pt, height: ${this.pageHeight}pt, margin: (left: ${marginLeft}pt, right: ${marginRight}pt, top: above, bottom: below), fill: ${typstColor(this.options.backgroundColor) ?? 'white'}, background: [${background}], header-ascent: 0pt, footer-descent: 0pt,
		header: block(height: above, inset: (top: ${marginTop}pt))[#align(top, head)],
		footer: block(height: below, inset: (bottom: ${marginBottom}pt))[#align(bottom)[${firstFooter ? '#context if here().page() == 1 { first } else { foot }' : '#foot'}]],
	)[${body}]
}`;
	}
}
