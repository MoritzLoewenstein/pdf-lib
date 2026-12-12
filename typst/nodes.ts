import {
	borderJoinAngles,
	borderRadii,
	boxInsets,
	resolveBorders,
	roundedSideArcs,
} from '../shared/borders.ts';
import type { DeltaOperation, QuillDelta } from '../shared/delta.ts';
import {
	deltaBlocks,
	deltaDimension,
	deltaHeadingLevel,
	type parseDeltaBlocks,
} from '../shared/delta.ts';
import { bundledFontFamily } from '../shared/font-assets.ts';
import {
	type HeadingLevel,
	headingStyle,
	textSettings,
} from '../shared/headings.ts';
import { fitImageSize } from '../shared/image-size.ts';
import { pointSettings, points } from '../shared/length.ts';
import { fixedMargin } from '../shared/margins.ts';
import {
	imageSettings,
	nodeSettings,
	type Resolved,
	richTextSettings,
	rowSettings,
	stretches,
} from '../shared/node-settings.ts';
import {
	type ListItem,
	listBlocks,
	paragraphBlock,
	type RichText,
} from '../shared/rich-text.ts';
import { svgSource } from '../shared/svg.ts';
import type {
	ColumnSettings,
	DeltaSettings,
	ImageSettings,
	ListSettings,
	ListStyle,
	NodeSettings,
	PageBreakSettings,
	PageSettings,
	ParagraphSettings,
	RowSettings,
	SvgSettings,
	TextSettings,
} from '../shared/types.ts';
import { parseLink } from '../shared/util.ts';
import {
	deltaSource,
	quoted,
	typstColor,
	typstParagraphs,
	withLink,
} from './delta-to-typst.ts';
import type { Renderer } from './renderer.ts';

function typstRadius(radii: readonly number[]): string {
	const corners = ['top-left', 'top-right', 'bottom-right', 'bottom-left'];
	return `(${corners.map((corner, i) => `${corner}: ${radii[i]}pt`).join(', ')})`;
}

// With equal radii and stroke widths, Typst's per-corner clamp agrees with
// CSS's box-wide scaling. Unequal corners or widths can clamp differently.
function nativeRounding(
	borders: ReturnType<typeof resolveBorders>,
	radii: readonly number[],
): boolean {
	return (
		radii.every((radius) => radius === radii[0]) &&
		Object.values(borders).every((edge) => edge?.width === borders.top?.width)
	);
}

// Here w/h are the actual Typst box dimensions, not layout estimates from JS.
function roundedBorderPaint(
	borders: ReturnType<typeof resolveBorders>,
	radii: readonly number[],
	fill: string | undefined | false,
): string {
	const edges = Object.values(borders);
	const widths = edges.map((edge) => edge?.width ?? 0);
	const joins = borderJoinAngles(widths);
	const arcs = edges.map((_, i) => roundedSideArcs(i, joins));
	const path = (
		arcs: ReturnType<typeof roundedSideArcs>,
		box: string,
		move: boolean,
	) =>
		arcs
			.map(({ corner, points }, i) => {
				const [start, a, b, end] = points.map(
					([x, y]) => `${box}(${corner}, ${x.toFixed(10)}, ${y.toFixed(10)})`,
				);
				return `curve.${i === 0 && move ? 'move' : 'line'}(${start}), curve.cubic(${a}, ${b}, ${end}),`;
			})
			.join('\n');
	const shape = (color: string, path: string) =>
		`place(top + left, curve(fill: ${color}, stroke: none, ${path} curve.close(mode: "straight")))`;
	const shapes = fill ? [shape(fill, path(arcs.flat(), 'outer', true))] : [];
	for (const [i, edge] of edges.entries()) {
		const color = edge && typstColor([...edge.color, edge.opacity]);
		if (!color) continue;
		const inside = arcs[i]
			.map(({ corner, points }) => ({ corner, points: [...points].reverse() }))
			.reverse();
		shapes.push(
			shape(
				color,
				`${path(arcs[i], 'outer', true)} ${path(inside, 'inner', false)}`,
			),
		);
	}
	return `
		let (t, r, b, l) = (${widths.map((width) => `${width}pt`).join(', ')})
		let radii = (${radii.map((radius) => `${radius}pt`).join(', ')})
		let fit(available, needed) = if needed > available { available / needed } else { 1 }
		let horizontal(a) = calc.max(a.at(0) + a.at(1), a.at(2) + a.at(3))
		let vertical(a) = calc.max(a.at(0) + a.at(3), a.at(1) + a.at(2))
		let scale = calc.min(fit(w, horizontal(radii)), fit(h, vertical(radii)))
		radii = radii.map(radius => radius * scale)
		let iw = calc.max(0pt, w - l - r)
		let ih = calc.max(0pt, h - t - b)
		let rx = radii.enumerate().map(((i, a)) => calc.max(0pt, a - if i in (1, 2) { r } else { l }))
		let ry = radii.enumerate().map(((i, a)) => calc.max(0pt, a - if i >= 2 { b } else { t }))
		let sx = fit(iw, horizontal(rx))
		let sy = fit(ih, vertical(ry))
		let point(i, x, y, w, h, a, b) = (
			(if i in (1, 2) { w - a } else { a }) + x * a,
			(if i >= 2 { h - b } else { b }) + y * b,
		)
		let outer(i, x, y) = point(i, x, y, w, h, radii.at(i), radii.at(i))
		let inner(i, x, y) = {
			let (px, py) = point(i, x, y, iw, ih, rx.at(i) * sx, ry.at(i) * sy)
			(px + l, py + t)
		}
		${shapes.join('\n')}
	`;
}

export function typstInset(inset: ReturnType<typeof boxInsets>) {
	if (Object.values(inset).every((v) => v === inset.top))
		return `${inset.top}pt`;
	return `(${Object.entries(inset)
		.map(([side, value]) => `${side}: ${value}pt`)
		.join(', ')})`;
}

export class Node {
	readonly renderer: Renderer;
	parent: Node | null = null;
	fixedHeight: number;
	minHeight: number;
	settings: Resolved;
	renderedAtHeight: number | null = null;

	constructor(renderer: Renderer, input: NodeSettings = {}) {
		this.renderer = renderer;
		this.settings = nodeSettings(input);
		this.fixedHeight =
			typeof this.settings.height === 'number' ? this.settings.height : -1;
		this.minHeight = this.settings.minHeight ?? 0;
	}

	setParent(parent: Node): this {
		this.parent = parent;
		return this;
	}
	get breakAfter() {
		return this.settings.breakAfter ?? 'auto';
	}
	protected get insets() {
		return boxInsets(this.settings);
	}
	protected get totalInsetX() {
		const { left, right } = this.insets;
		return left + right;
	}
	get totalInsetY() {
		const { top, bottom } = this.insets;
		return top + bottom;
	}
	get maxWidth(): number {
		return this.settings.maxWidth ?? this.renderer.contentWidth;
	}
	get width() {
		return typeof this.settings.width === 'number'
			? Math.min(this.settings.width, this.maxWidth)
			: 0;
	}
	get innerWidth() {
		return this.width - this.totalInsetX;
	}
	get height(): number {
		return Math.max(this.minHeight, this.totalInsetY);
	}
	get flowMarginTop(): number {
		return fixedMargin(this.settings.marginTop);
	}
	get flowMarginBottom(): number {
		return this.settings.marginBottom ?? 0;
	}
	get totalHeight() {
		return (
			(this.fixedHeight < 0 ? this.height : this.fixedHeight) +
			(this.settings.marginBottom ?? 0)
		);
	}
	get emptyFlowBox(): boolean {
		return this.layoutContent === false || this.renderer.isNativeEmpty(this);
	}
	/** @internal Undefined when the native content must be measured. */
	get layoutContent(): boolean | undefined {
		if (this.settings.alignSelf === 'stretch' || this.settings.fillLastPage)
			return true;
		if (this.fixedHeight >= 0) return this.fixedHeight > 0;
		if (this.minHeight > 0 || this.totalInsetY > 0) return true;
		return this.hasBodyContent;
	}
	protected get hasBodyContent(): boolean | undefined {
		if (this.height > 0) return true;
		if (
			this.content !== Node.prototype.content ||
			this.toTypst !== Node.prototype.toTypst
		)
			return undefined;
		return false;
	}
	/** @internal Descendants in the vertical flow, excluding flex items. */
	get bodyDescendants(): Node[] {
		return [];
	}
	/** @internal Direct children in the authored layout tree. */
	get layoutChildren(): readonly Node[] {
		return [];
	}
	get hasFlowBreak(): boolean {
		return false;
	}
	get splittable() {
		return false;
	}
	get isSplittable() {
		return this.splittable;
	}
	split(_startingY: number, _extraMargin = 0): Node[] {
		return [this];
	}
	async prepareForRender(): Promise<void> {}
	async render(
		x: number,
		y: number,
		lastElementOfDocument = false,
	): Promise<void> {
		await this.renderer.placeNode(this, x, y, lastElementOfDocument);
	}

	protected async content(): Promise<string> {
		return '';
	}
	protected get minHeightAlign() {
		return 'top';
	}

	/** Generate native layout, not coordinates or pre-wrapped text. */
	async toTypst(
		last = false,
		stretchCell: boolean | 'frame' = false,
		body?: string,
		marginBottom = this.flowMarginBottom,
		marginTop = this.flowMarginTop,
		measureNaturalHeight = false,
	): Promise<string> {
		const { settings: s, renderer: r } = this;
		const height =
			last && s.fillLastPage
				? '1fr'
				: this.fixedHeight >= 0 && !measureNaturalHeight
					? `${this.fixedHeight}pt`
					: undefined;
		const fit = s.width === 'fit-content' && !(this instanceof Page);
		const inset = typstInset(this.insets);
		const borders = resolveBorders(s);
		const radii = borderRadii(s);
		const frame =
			stretchCell === 'frame' ? '' : this.borderFrame(borders, radii);
		const content = body ?? (await this.content());
		const inner = withLink(content, parseLink(s.link));
		const minHeight = !height
			? Math.max(0, this.minHeight - this.totalInsetY)
			: 0;
		const gap = marginTop ? `#v(${r.length(marginTop)}, weak: true)\n` : '';
		const rounded = radii.some((radius) => radius > 0);
		const native = rounded && nativeRounding(borders, radii);
		const round = rounded ? `, radius: ${typstRadius(radii)}` : '';
		const fill =
			(!stretchCell || (stretchCell !== 'frame' && rounded)) &&
			typstColor(s.backgroundColor);
		// In plain vertical flow the containing block already constrains text.
		// An RTL language can right-anchor a narrower auto block after wrapping.
		const natural =
			fit &&
			this instanceof Text &&
			this.canUseNaturalWidth &&
			!frame &&
			!fill &&
			!minHeight &&
			!height &&
			!s.link;
		const fitted = fit && !natural ? '#fitted-body' : inner;
		const sized = minHeight
			? `#grid(columns: (1fr, 0pt), grid.cell(breakable: ${this.splittable}${this.minHeightAlign === 'top' ? '' : `, align: ${this.minHeightAlign}`})[${fitted}], [#block(width: 0pt, height: ${minHeight}pt)])`
			: fitted;
		const width = fit
			? natural
				? 'auto'
				: 'fitted-width'
			: stretchCell
				? '100%'
				: r.length(this.width);
		// Keep a full-size matte where Typst's native fill doesn't match the
		// outer silhouette (square translucent strokes or unequal rounding).
		const separateFill =
			fill &&
			!native &&
			Object.values(borders).some(
				(edge) => edge && (rounded || edge.opacity < 1),
			);
		// The document sets block spacing to zero; only emit overrides.
		const flow = [
			height && `height: ${height}`,
			(height || !this.splittable) && 'breakable: false',
			this.breakAfter === 'avoid' && 'sticky: true',
			marginBottom && `below: ${r.length(marginBottom)}`,
		]
			.filter(Boolean)
			.map((arg) => `, ${arg}`)
			.join('');
		const customPaint =
			(frame || fill) &&
			rounded &&
			!native &&
			!stretchCell &&
			height !== '1fr' &&
			(height || !this.splittable);
		const block = customPaint
			? `context {
				let w = ${width}
				let content = block(width: w, inset: ${inset}, spacing: 0pt, breakable: false${height ? `, height: ${height}` : ''})[\n${sized}\n]
				let h = ${height ?? 'measure(content).height'}
				block(width: w${flow})[
					#{ ${roundedBorderPaint(borders, radii, fill)} }
					#content
				]
			}`
			: separateFill
				? `block(width: ${width}${flow}, fill: ${fill}${round})[\n#block(width: ${width}, ${height ? 'height: 100%, ' : ''}inset: ${inset}, breakable: ${!height && this.splittable}, spacing: 0pt${frame ? `, ${frame}` : ''})[\n${sized}\n]\n]`
				: `block(width: ${width}${flow}${inset === '0pt' ? '' : `, inset: ${inset}`}${fill ? `, fill: ${fill}` : ''}${frame ? `, ${frame}` : fill ? round : ''})[\n${sized}\n]`;
		if (!fit || natural) return `${gap}#${block}`;
		const cap = r.length(
			Math.min(this.maxWidth, this.parent?.innerWidth ?? Infinity),
		);
		return `${gap}#context { let fitted-body = [${inner}]; let fitted-width = calc.min(${cap}, measure(block(inset: ${inset}, fitted-body)).width); ${block} }`;
	}

	borderFrame(
		resolved = resolveBorders(this.settings),
		radii = borderRadii(this.settings),
	): string {
		const borders = Object.entries(resolved);
		if (!borders.some(([, edge]) => edge)) return '';
		const rounded = radii.some((radius) => radius > 0);
		// A zero-width neighbor keeps the native corner join without painting an edge.
		const stroke = borders
			.map(
				([side, edge]) =>
					`${side}: ${edge ? `${this.renderer.length(edge.width)} + ${typstColor([...edge.color, edge.opacity])}` : rounded ? '0pt + rgb("#00000000")' : 'none'}`,
			)
			.join(', ');
		// Typst joins block strokes at their centerlines. Move each centerline
		// inward by half its width so the whole joined border stays in the box.
		const outset = borders
			.map(
				([side, edge]) =>
					`${side}: ${this.renderer.length(-(edge?.width ?? 0) / 2)}`,
			)
			.join(', ');
		if (rounded && nativeRounding(resolved, radii))
			return `stroke: (${stroke}), outset: (${outset}), radius: ${typstRadius(radii)}`;
		// Typst accepts circular centerlines, so use the thinner neighbor's inset.
		const corners = rounded
			? `, radius: ${typstRadius(
					radii.map((radius, i) => {
						const inset =
							Math.min(
								borders[i][1]?.width ?? 0,
								borders[(i + 3) % 4][1]?.width ?? 0,
							) / 2;
						return Math.max(0, radius - inset);
					}),
				)}`
			: '';
		return `stroke: (${stroke}), outset: (${outset})${corners}`;
	}
}

/** A page boundary in document flow or a breakable Column. */
export class PageBreak extends Node {
	readonly skipIfEmpty: boolean;

	constructor(
		renderer: Renderer,
		{ skipIfEmpty = true }: PageBreakSettings = {},
	) {
		super(renderer);
		this.skipIfEmpty = skipIfEmpty;
	}

	get emptyFlowBox() {
		return false;
	}
	get layoutContent() {
		return true;
	}
	get hasFlowBreak() {
		return true;
	}
	async toTypst() {
		return `#pagebreak(weak: ${this.skipIfEmpty})`;
	}
}

/** A weak gap is discarded when Typst breaks the page between the siblings. */
export function flowGap(node: Node, previous?: Node) {
	return previous && !(previous instanceof PageBreak)
		? Math.max(previous.flowMarginBottom, node.flowMarginTop)
		: 0;
}

export class Column extends Node {
	declare settings: Resolved<ColumnSettings>;
	protected children: Node[] = [];
	constructor(renderer: Renderer, settings: ColumnSettings = {}) {
		super(renderer, settings);
	}
	get layoutChildren(): readonly Node[] {
		return this.children;
	}
	get splittable() {
		return (
			(this.settings.breakInside ?? 'auto') === 'auto' && this.fixedHeight < 0
		);
	}
	get hasFlowBreak() {
		return this.splittable && this.children.some((node) => node.hasFlowBreak);
	}

	addNode(node: Node): this {
		this.children.push(node.setParent(this));
		return this;
	}
	addNodes(nodes: Node[]): this {
		for (const node of nodes) this.addNode(node);
		return this;
	}
	get nodeLength() {
		return this.children.length;
	}
	get lastNode() {
		return this.children.at(-1);
	}
	removeLastNode() {
		return this.children.pop();
	}
	#gapBefore(node: Node, previous?: Node) {
		if (!previous || previous instanceof PageBreak || node instanceof PageBreak)
			return 0;
		return (
			flowGap(node, previous) + (this.settings.rowGap ?? this.settings.gap ?? 0)
		);
	}
	get height(): number {
		const children = this.children.filter((node) => !node.emptyFlowBox);
		return Math.max(
			this.minHeight,
			children.reduce(
				(sum, node, i) =>
					sum +
					(node.fixedHeight >= 0 ? node.fixedHeight : node.height) +
					this.#gapBefore(node, children[i - 1]),
				this.totalInsetY,
			),
		);
	}
	protected get hasBodyContent() {
		return this.children.some((node) => !node.emptyFlowBox);
	}
	get bodyDescendants() {
		return this.children.flatMap((node) => [node, ...node.bodyDescendants]);
	}
	async prepareForRender() {
		await Promise.all(this.children.map((node) => node.prepareForRender()));
	}
	protected async content(): Promise<string> {
		return this.group(this.children.filter((node) => !node.emptyFlowBox));
	}
	private async group(nodes: Node[]) {
		return (
			await Promise.all(
				nodes.map(async (node, i) => {
					const autoMargin =
						node.settings.marginTop === 'auto' && this.fixedHeight >= 0;
					const gap = this.#gapBefore(node, nodes[i - 1]);
					return (
						(autoMargin ? '#v(1fr)\n' : '') +
						(await node.toTypst(false, false, undefined, 0, gap))
					);
				}),
			)
		).join('\n');
	}
	/** Split only at explicitly requested breaks; Typst handles natural page breaks. */
	async fragments(
		last: boolean,
		marginBottom = this.flowMarginBottom,
		marginTop = this.flowMarginTop,
	): Promise<(string | PageBreak)[]> {
		const fragments: (string[] | PageBreak)[] = [];
		let current: string[] = [];
		const flush = () => {
			if (current.length) fragments.push(current);
			current = [];
		};
		let previous: Node | undefined;
		for (const node of this.children) {
			if (node.emptyFlowBox && !node.hasFlowBreak) continue;
			const top = this.#gapBefore(node, previous);
			const chunks =
				node instanceof PageBreak
					? [node]
					: node instanceof Column && node.hasFlowBreak
						? await node.fragments(false, 0, top)
						: [await node.toTypst(false, false, undefined, 0, top)];
			for (const chunk of chunks) {
				if (chunk instanceof PageBreak) {
					flush();
					fragments.push(chunk);
				} else if (chunk) current.push(chunk);
			}
			previous = current.length ? node : undefined;
		}
		flush();
		let lastContent = fragments.length - 1;
		while (lastContent >= 0) {
			const fragment = fragments[lastContent];
			if (Array.isArray(fragment) && fragment.length) break;
			lastContent--;
		}
		return Promise.all(
			fragments.map((nodes, i) =>
				nodes instanceof PageBreak
					? nodes
					: this.toTypst(
							last && i === lastContent,
							false,
							nodes.join('\n'),
							i === fragments.length - 1 ? marginBottom : 0,
							i === 0 ? marginTop : 0,
						),
			),
		);
	}
}

/** A top-level column occupying exactly one page. */
export class Page extends Column {
	readonly size: NonNullable<PageSettings['size']>;

	constructor(renderer: Renderer, settings: PageSettings = {}) {
		super(renderer, settings);
		this.size = settings.size ?? 'a4';
		this.settings.width = pointSettings(settings, 'width').width;
	}

	get splittable(): boolean {
		return false;
	}

	get width(): number {
		return Math.min(
			typeof this.settings.width === 'number'
				? this.settings.width
				: this.renderer.contentWidth,
			this.maxWidth,
		);
	}
}

export class Row extends Node {
	declare settings: Resolved<RowSettings, 'columnGap' | 'rowGap'>;
	nodes: Node[] = [];
	wraps: Row[] = [];
	constructor(renderer: Renderer, settings: RowSettings = {}) {
		super(renderer, rowSettings(settings));
	}
	get layoutChildren(): readonly Node[] {
		return this.nodes;
	}
	get splittable() {
		return (
			(this.settings.breakInside ?? 'auto') === 'auto' && this.fixedHeight < 0
		);
	}
	addNode(node: Node, dontWrap = false): this {
		return this.addNodes([node], dontWrap);
	}
	addNodes(nodes: Node[] = [], dontWrap = false): this {
		this.nodes.push(...nodes);
		for (const node of nodes) node.setParent(this);
		if (!dontWrap) this.wrap();
		return this;
	}
	wrap() {
		this.wraps = [];
		if (this.settings.flexWrap !== 'wrap') return;
		let used = 0;
		for (const node of this.nodes) {
			const previousRow = this.wraps.at(-1);
			if (
				!previousRow ||
				used + this.settings.columnGap + node.width > this.innerWidth
			) {
				const row = new Row(this.renderer, {
					...this.settings,
					width: this.innerWidth,
					height:
						typeof this.settings.height === 'number'
							? this.settings.height
							: undefined,
					flexWrap: 'nowrap',
					paddingLeft: 0,
					paddingRight: 0,
					paddingTop: 0,
					paddingBottom: 0,
				});
				this.wraps.push(row);
				used = 0;
			}
			const row = this.wraps[this.wraps.length - 1];
			used += node.width + (row.nodes.length ? this.settings.columnGap : 0);
			row.nodes.push(node);
		}
		if (this.wraps.length === 1) this.wraps = [];
	}
	get height(): number {
		const height = this.wraps.length
			? this.wraps.reduce((sum, row) => sum + row.height, 0) +
				(this.wraps.length - 1) * this.settings.rowGap
			: Math.max(0, ...this.nodes.map((node) => node.totalHeight));
		return Math.max(this.minHeight, height + this.totalInsetY);
	}
	protected get hasBodyContent() {
		return this.nodes.some((node) => !node.emptyFlowBox);
	}
	async prepareForRender() {
		await Promise.all(this.nodes.map((node) => node.prepareForRender()));
		this.wrap();
	}
	protected async content(): Promise<string> {
		if (this.wraps.length) {
			const lines = await Promise.all(this.wraps.map((wrap) => wrap.content()));
			return lines.join(
				this.settings.rowGap
					? `\n#v(${this.renderer.length(this.settings.rowGap)}, weak: true)\n`
					: '\n',
			);
		}
		if (!this.nodes.length) return '';
		const spread = this.settings.justifyContent === 'space-between';
		const tracks: string[] = [];
		const cells: string[] = [];
		const stretchBorder =
			!this.splittable ||
			(this.nodes.every((node) => !node.splittable) &&
				this.nodes.some(
					(node) =>
						stretches(this.settings.alignItems, node.settings.alignSelf) &&
						(node.borderFrame() ||
							(node.settings.backgroundColor &&
								borderRadii(node.settings).some((radius) => radius > 0))),
				));
		for (const node of this.nodes) {
			if (spread && tracks.length) {
				tracks.push('1fr');
				cells.push('[]');
			}
			tracks.push(
				node.settings.width === 'fit-content'
					? 'auto'
					: this.renderer.length(node.width),
			);
			const stretch = stretches(
				this.settings.alignItems,
				node.settings.alignSelf,
			);
			const borders = resolveBorders(node.settings);
			const radii = borderRadii(node.settings);
			const frame =
				stretch && stretchBorder ? node.borderFrame(borders, radii) : '';
			const rounded = radii.some((radius) => radius > 0);
			const fill = stretch
				? typstColor(node.settings.backgroundColor)
				: undefined;
			// Only a nonfragmenting cell exposes its final height to layout().
			// Grid also calls the overlay while probing its unbounded natural size.
			const overlay =
				rounded && stretchBorder && (fill || frame)
					? `#layout(size => {
					let (width: w, height: h) = size
					if w / 1pt < calc.inf and h / 1pt < calc.inf {
						${nativeRounding(borders, radii) ? `place(top + left, rect(width: w, height: h, fill: ${fill || 'none'}, ${frame || `stroke: none, radius: ${typstRadius(radii)}`}))` : roundedBorderPaint(borders, radii, fill)}
					}
				})\n`
					: frame
						? `#layout(size => place(top + left, rect(width: size.width, height: size.height, ${frame})))\n`
						: '';
			cells.push(
				`grid.cell(breakable: ${this.splittable && !stretchBorder}${stretch ? `, fill: ${rounded ? 'none' : (fill ?? 'none')}` : ''})[${overlay}${await node.toTypst(false, overlay ? 'frame' : stretch)}]`,
			);
		}
		// A flexible spacer track has a gutter on each side.
		const gutter = spread
			? this.settings.columnGap / 2
			: this.settings.columnGap;
		return `#grid(columns: (${tracks.join(', ')},), column-gutter: ${this.renderer.length(gutter)}, ${cells.join(', ')})`;
	}
}

export class Text extends Node {
	declare settings: Resolved<TextSettings, 'fontSize'>;
	private readonly text: string;

	constructor(renderer: Renderer, text: string, settings: TextSettings = {}) {
		super(
			renderer,
			textSettings(settings, renderer.fontSize, renderer.headings),
		);
		this.text = text;
	}
	get splittable(): boolean {
		return (
			(this.settings.breakInside ??
				(this.settings.headingLevel ? 'avoid' : 'auto')) === 'auto' &&
			this.fixedHeight < 0 &&
			this.settings.writingMode !== 'sideways-lr'
		);
	}
	get lines() {
		return this.text.split(/\r?\n/);
	}
	/** @internal */
	get canUseNaturalWidth() {
		return (
			!this.renderer.language &&
			(!this.parent || this.parent instanceof Column) &&
			this.settings.textAlign === 'left' &&
			this.settings.writingMode === 'horizontal-tb' &&
			!this.settings.headingLevel &&
			(this.parent
				? this.maxWidth >= this.parent.innerWidth
				: this.maxWidth === this.renderer.contentWidth)
		);
	}
	protected get hasBodyContent() {
		return this.text.length > 0;
	}
	get totalHeight(): number {
		return super.totalHeight + this.flowMarginTop;
	}
	calculateTextHeight(text: string | string[]) {
		return (
			(Array.isArray(text) ? text : text.split(/\r?\n/)).length *
			this.renderer.getTextHeight(this.settings.fontSize)
		);
	}
	get height(): number {
		return Math.max(
			this.minHeight,
			this.calculateTextHeight(this.lines) + this.totalInsetY,
		);
	}
	get width() {
		if (this.settings.width !== 'fit-content') return super.width;
		return Math.min(
			this.maxWidth,
			this.parent?.innerWidth ?? Infinity,
			Math.max(
				...this.lines.map((line) =>
					this.renderer.getTextWidth(line, this.settings.fontSize),
				),
			) + this.totalInsetX,
		);
	}
	protected get minHeightAlign() {
		if (this.settings.writingMode === 'sideways-lr') return 'top';
		return { start: 'top', center: 'horizon', end: 'bottom' }[
			this.settings.alignContent ?? 'start'
		];
	}
	protected async content(): Promise<string> {
		if (!this.text) return '';
		const layout = this.textLayout();
		const level = this.settings.headingLevel;
		return level === undefined
			? layout
			: `#show heading: set block(above: 0pt, below: 0pt, sticky: false)\n#heading(level: ${level})[${layout}]`;
	}
	/** @internal Native probe for one indivisible line in the actual font. */
	lineProbe() {
		return this.text.trim() ? this.textLayout(['I']) : '';
	}
	private textLayout(lines = this.lines) {
		const s = this.settings;
		const text = lines.map((line) => `#${quoted(line)}`).join('#linebreak()');
		const font = this.renderer.fontFamily(s.fontFamily, s);
		const align =
			s.textAlign === 'right'
				? 'right'
				: s.textAlign === 'center'
					? 'center'
					: 'left';
		const family =
			font === bundledFontFamily
				? quoted(font)
				: `(${quoted(font)}, ${quoted(bundledFontFamily)})`;
		const style = `#set text(font: ${family}, size: ${this.renderer.length(s.fontSize)}, fill: ${typstColor(s.color) ?? 'black'}, weight: ${s.fontWeight === 'bold' ? '"bold"' : '"regular"'}, style: ${s.fontStyle === 'italic' ? '"italic"' : '"normal"'})`;
		const paragraph = (body: string) =>
			`${style}\n${typstParagraphs(body, s.textAlign === 'justify', this.renderer.lineHeightFactor)}`;
		if (s.writingMode !== 'sideways-lr') {
			const cross = this.minHeightAlign;
			return paragraph(
				`#align(${align}${cross === 'top' ? '' : ` + ${cross}`})[${text}]`,
			);
		}
		const vertical =
			align === 'right' ? 'top' : align === 'center' ? 'horizon' : 'bottom';
		const cross =
			s.alignContent === 'start'
				? 'left'
				: s.alignContent === 'end'
					? 'right'
					: 'center';
		const height =
			this.fixedHeight >= 0
				? `${Math.max(0, this.fixedHeight - this.totalInsetY)}pt`
				: 'auto';
		const width = s.width === 'fit-content' ? 'auto' : '100%';
		// Align the lines in reading coordinates, independently of the rotated block.
		return paragraph(
			`#block(width: ${width}, height: ${height}, spacing: 0pt)[#align(${cross} + ${vertical})[#rotate(-90deg, reflow: true)[#align(${align} + top)[${text}]]]]`,
		);
	}
}

export class Heading extends Text {
	constructor(
		renderer: Renderer,
		level: HeadingLevel,
		text: string,
		settings: TextSettings = {},
	) {
		super(renderer, text, { ...settings, headingLevel: level });
	}
}

const heading = (
	level: HeadingLevel,
): (new (
	renderer: Renderer,
	text: string,
	settings?: TextSettings,
) => Heading) =>
	class extends Heading {
		constructor(renderer: Renderer, text: string, settings?: TextSettings) {
			super(renderer, level, text, settings);
		}
	};

export const [H1, H2, H3, H4, H5, H6] = ([1, 2, 3, 4, 5, 6] as const).map(
	heading,
);

export class Image extends Node {
	declare settings: Resolved<ImageSettings, 'width' | 'height'>;
	protected readonly source: string;
	protected imageHeight: number;
	#imageWidth?: number;

	constructor(
		renderer: Renderer,
		source: string,
		settings: ImageSettings = {},
	) {
		const { width, height, ...box } = imageSettings(settings);
		super(renderer, box);
		this.source = source;
		this.settings.width = width;
		this.settings.height = height;
		this.imageHeight = typeof height === 'number' ? height : 0;
	}
	get width() {
		return this.#imageWidth ?? super.width;
	}
	get height(): number {
		return Math.max(this.minHeight, this.imageHeight);
	}
	protected async dimensions(): Promise<{ width: number; height: number }> {
		return this.renderer.getImageDimensions(this.source);
	}
	async prepareForRender() {
		const s = this.settings;
		const { width, height } = await fitImageSize(
			typeof s.width === 'number' ? s.width : 'auto',
			s.height,
			this.maxWidth,
			s.maxHeight ?? Infinity,
			() => this.dimensions(),
			{ width: this.totalInsetX, height: this.totalInsetY },
		);
		this.#imageWidth = width;
		this.imageHeight = height;
	}
	protected async content(): Promise<string> {
		return this.renderer.image(
			this.source,
			this.renderer.length(this.innerWidth),
			this.renderer.length(this.imageHeight - this.totalInsetY),
			'stretch',
			this.settings.alt,
		);
	}
}

/** SVG is embedded natively; no browser DOM or jsPDF dependency is required. */
export class Svg extends Image {
	constructor(renderer: Renderer, source: string, settings: SvgSettings = {}) {
		super(renderer, svgSource(source), settings);
	}
	protected async dimensions() {
		return this.renderer.getSvgDimensions(this.source);
	}
	protected async content(): Promise<string> {
		return this.renderer.image(
			this.source,
			this.renderer.length(this.innerWidth),
			this.renderer.length(this.imageHeight - this.totalInsetY),
			'contain',
			this.settings.alt,
		);
	}
}

class RichTextFlow extends Node {
	declare settings: Resolved<ReturnType<typeof richTextSettings>>;
	private readonly blocks: ReturnType<typeof parseDeltaBlocks>;
	readonly #images = new Map<
		Extract<ReturnType<typeof parseDeltaBlocks>[number], { type: 'image' }>,
		Image
	>();
	constructor(
		renderer: Renderer,
		blocks: ReturnType<typeof parseDeltaBlocks>,
		settings: DeltaSettings = {},
	) {
		super(renderer, richTextSettings(settings, renderer.fontSize));
		this.blocks = blocks;
		for (const block of blocks) {
			if (block.type !== 'image') continue;
			const a = block.attributes;
			this.#images.set(
				block,
				new Image(renderer, block.source, {
					width: deltaDimension(a.width) ?? 'auto',
					height: deltaDimension(a.height) ?? 'auto',
					maxHeight: settings.image?.maxHeight,
					link: a.link,
					alt: a.alt,
				}),
			);
		}
	}
	get layoutChildren(): readonly Node[] {
		return [...this.#images.values()];
	}
	async prepareForRender() {
		const image: DeltaSettings['image'] = this.settings.image;
		await Promise.all(
			this.layoutChildren.map((node) => {
				node.settings.maxWidth = Math.min(
					this.innerWidth -
						points(image?.marginLeft ?? 0) -
						points(image?.marginRight ?? 0),
					points(image?.maxWidth ?? Infinity),
				);
				return node.prepareForRender();
			}),
		);
	}
	get splittable() {
		return true;
	}
	private headingAt(index: number) {
		const block = this.blocks.at(index);
		if (
			block?.type !== 'line' ||
			!block.segments.length ||
			block.attributes.list === 'ordered' ||
			block.attributes.list === 'bullet'
		)
			return;
		const level = deltaHeadingLevel(
			block.attributes.header,
			this.settings.headingStartLevel,
		);
		if (level)
			return headingStyle(level, this.settings.fontSize, {
				...this.renderer.headings?.[level],
				...this.settings.headings?.[level],
			});
	}
	// Typst discards weak gaps at a container boundary; carry them in the outer flow instead.
	get flowMarginTop(): number {
		const first = this.blocks.findIndex(
			(block) => block.type === 'image' || block.segments.length,
		);
		const blanks = first < 0 ? this.blocks.length : first;
		return Math.max(
			super.flowMarginTop,
			blanks * this.settings.fontSize +
				(first < 0 ? 0 : (this.headingAt(first)?.marginTop ?? 0)),
		);
	}
	protected get hasBodyContent() {
		return this.blocks.some(
			(block) =>
				block.type === 'image' ||
				block.segments.length > 0 ||
				!!block.attributes.list,
		);
	}
	get flowMarginBottom(): number {
		for (let i = this.blocks.length - 1; i >= 0; i--) {
			const block = this.blocks[i];
			if (block.type === 'image' || block.segments.length) {
				return (
					super.flowMarginBottom +
					(this.blocks.length - 1 - i) * this.settings.fontSize +
					(this.headingAt(i)?.marginBottom ?? 0)
				);
			}
		}
		return super.flowMarginBottom;
	}
	protected async content(): Promise<string> {
		const s: DeltaSettings = this.settings as DeltaSettings;
		const r = this.renderer;
		const listStyle = (
			defaults?: ListStyle,
			overrides?: ListStyle,
		): ListStyle => ({
			marginLeft: overrides?.marginLeft ?? defaults?.marginLeft,
			gap: overrides?.gap ?? defaults?.gap,
		});
		const assets = new Map(
			await Promise.all(
				Array.from(this.#images, async ([block, image]) => {
					await image.prepareForRender();
					const options = s.image;
					return [
						block,
						`#pad(left: ${r.length(options?.marginLeft ?? 0)}, right: ${r.length(options?.marginRight ?? 0)}, top: ${r.length(options?.marginTop ?? 4)}, bottom: ${r.length(options?.marginBottom ?? 1)})[${await image.toTypst()}]`,
					] as const;
				}),
			),
		);
		const levels = [1, 2, 3, 4, 5, 6] as const;
		return deltaSource(
			this.blocks,
			{
				fontFamily: r.fontFamily(s.fontFamily),
				fallbackFont: s.fallbackFont && r.fontFamily(s.fallbackFont),
				fontSize: s.fontSize,
				language: s.language ?? r.language,
				textAlign: s.textAlign,
				headingStartLevel: s.headingStartLevel,
				headings: Object.fromEntries(
					levels.map((level) => [
						level,
						{ ...r.headings?.[level], ...s.headings?.[level] },
					]),
				),
				color: s.color,
				linkStyle: s.linkStyle,
				autoLinkBehavior: s.autoLinkBehavior ?? r.autoLinkBehavior,
				lineHeight: s.lineHeight,
				orderedList: listStyle(r.orderedList, s.orderedList),
				unorderedList: listStyle(r.unorderedList, s.unorderedList),
				textDecorationThickness: s.textDecorationThickness,
			},
			(block) => {
				const asset = assets.get(block);
				if (asset === undefined) throw new Error('Missing Delta image');
				return asset;
			},
			true,
			(face) => r.fontFamily(s.fontFamily, face),
		);
	}
}

export class Delta extends RichTextFlow {
	constructor(
		renderer: Renderer,
		delta: QuillDelta | DeltaOperation[],
		settings: DeltaSettings = {},
	) {
		super(renderer, deltaBlocks(delta), settings);
	}
}

export class Paragraph extends RichTextFlow {
	constructor(
		renderer: Renderer,
		content: RichText,
		settings: ParagraphSettings = {},
	) {
		super(renderer, [paragraphBlock(content)], {
			width: renderer.contentWidth,
			...settings,
		});
	}
}

export class OrderedList extends RichTextFlow {
	constructor(
		renderer: Renderer,
		items: readonly ListItem[],
		settings: ListSettings = {},
	) {
		super(renderer, listBlocks(items, 'ordered'), {
			width: renderer.contentWidth,
			...settings,
		});
	}
}

export class UnorderedList extends RichTextFlow {
	constructor(
		renderer: Renderer,
		items: readonly ListItem[],
		settings: ListSettings = {},
	) {
		super(renderer, listBlocks(items, 'unordered'), {
			width: renderer.contentWidth,
			...settings,
		});
	}
}
