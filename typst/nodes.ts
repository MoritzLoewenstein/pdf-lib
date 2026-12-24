import {
	borderArcs,
	borderRadii,
	type boxInsets,
	type resolveBorders,
	roundedBorder,
} from '../shared/borders.ts';
import {
	pageLabel,
	referenceOverflow,
	referenceVerticalOverflow,
} from '../shared/contents.ts';
import {
	deltaDimension,
	deltaHeadingLevel,
	type parseDeltaBlocks,
} from '../shared/delta.ts';
import { applyColumnBasis } from '../shared/flex.ts';
import { bundledFontFamily } from '../shared/font-preset.ts';
import {
	applyTextDefaults,
	headingStyle,
	textEdges,
	textSettings,
	transformText,
} from '../shared/headings.ts';
import {
	fitImageSize,
	imagePlacement,
	positionFractions,
} from '../shared/image-size.ts';
import { LayoutNode } from '../shared/layout-node.ts';
import { pointSettings, points, relativePoints } from '../shared/length.ts';
import { fixedMargin } from '../shared/margins.ts';
import {
	alignment,
	imageSettings,
	type Resolved,
	richTextSettings,
	rowSettings,
} from '../shared/node-settings.ts';
import type { OrderedList, UnorderedList } from '../shared/nodes.ts';
import { nestedListSettings } from '../shared/rich-text.ts';
import { svgSource } from '../shared/svg.ts';
import type {
	ColumnSettings,
	DeltaSettings,
	ImageSettings,
	ListSettings,
	ListStyle,
	PageBreakSettings,
	PageSettings,
	RowSettings,
	SvgSettings,
	TextSettings,
} from '../shared/types.ts';
import { parseLink } from '../shared/util.ts';
import { backgroundLayer } from './background.ts';
import {
	bundledEdges,
	bundledLeading,
	deltaSource,
	firstTarget,
	pageExpression,
	pageLabelSource,
	paragraphStyle,
	quoted,
	targetLabel,
	typstColor,
	typstLanguage,
	withLink,
} from './delta-to-typst.ts';
import type { TypstDocument as Renderer } from './document.ts';
import { distributeHeight } from './flex.ts';
import type { LayoutTemplates } from './templates.ts';

// Position the group in the grid cell without passing its alignment to descendants.
function alignedCellBody(body: string) {
	return `#block(width: 100%)[#set align(top)\n${body}]`;
}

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

function roundedBorderPaint(
	borders: ReturnType<typeof resolveBorders>,
	radii: readonly number[],
	fill: string | undefined | false,
	templates?: LayoutTemplates,
	width?: number | string,
	height?: number | string,
): string {
	const edges = Object.values(borders);
	const arcs = borderArcs(edges);
	const paints = [
		fill || 'none',
		...edges.map((edge) =>
			edge ? typstColor([...edge.color, edge.opacity]) : 'none',
		),
	];
	// Fitted and stretched boxes can still depend on Typst's layout context.
	const fixed = typeof width === 'number' && typeof height === 'number';
	const corners = fixed
		? ''
		: `(${radii.map((radius) => `${radius}pt`).join(', ')})`;
	const colors = `(${paints.join(', ')})`;
	const args = fixed ? colors : `w, h, ${corners}, ${colors}`;
	const key = `${!!fill}:${arcs.key}:${fixed ? [width, height, ...radii].join(',') : 'dynamic'}`;
	const cached = templates?.roundedBorders.get(key);
	if (cached) return `${cached}(${args})`;
	const body = fixed
		? roundedShapes(roundedBorder(width, height, radii, arcs), !!fill, true)
		: roundedGeometry(arcs, !!fill);
	if (!templates)
		return `${fixed ? '' : `let radii = ${corners}\n`}let colors = ${colors}\n${body}`;
	const name = `pdf-lib-rounded-${templates.roundedBorders.size}`;
	templates.roundedBorders.set(key, name);
	templates.definitions.push(
		`#let ${name}(${fixed ? 'colors' : 'w, h, radii, colors'}) = {${body}}\n`,
	);
	return `${name}(${args})`;
}

function roundedShapes(
	{ outer, inner }: Pick<ReturnType<typeof borderArcs>, 'outer' | 'inner'>,
	filled: boolean,
	fixed: boolean,
) {
	const path = (arcs: (typeof outer)[number], box: string, move: boolean) =>
		arcs
			.map(({ corner, points }, i) => {
				const [start, a, b, end] = points.map(([x, y]) =>
					fixed
						? `(${+x.toFixed(10)}pt,${+y.toFixed(10)}pt)`
						: `${box}(${corner}, ${x.toFixed(10)}, ${y.toFixed(10)})`,
				);
				return `curve.${i === 0 && move ? 'move' : 'line'}(${start}), curve.cubic(${a}, ${b}, ${end}),`;
			})
			.join('\n');
	const shape = (index: number, path: string) =>
		`place(top + left, curve(fill: colors.at(${index}), stroke: none, ${path} curve.close(mode: "straight")))`;
	const shapes = filled ? [shape(0, path(outer.flat(), 'outer', true))] : [];
	for (const [i, inside] of inner.entries()) {
		if (!inside.length) continue;
		shapes.push(
			shape(
				i + 1,
				`${path(outer[i], 'outer', true)} ${path(inside, 'inner', false)}`,
			),
		);
	}
	return shapes.join('\n');
}

// Here w/h are the actual Typst box dimensions, not layout estimates from JS.
function roundedGeometry(arcs: ReturnType<typeof borderArcs>, filled: boolean) {
	return `
		let (t, r, b, l) = (${arcs.widths.map((width) => `${width}pt`).join(', ')})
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
		${roundedShapes(arcs, filled, false)}
	`;
}

export function typstInset(inset: ReturnType<typeof boxInsets>) {
	if (
		inset.top === inset.right &&
		inset.top === inset.bottom &&
		inset.top === inset.left
	)
		return `${inset.top}pt`;
	return `(${Object.entries(inset)
		.map(([side, value]) => `${side}: ${value}pt`)
		.join(', ')})`;
}

export class Node<R extends Renderer = Renderer> extends LayoutNode<
	R,
	Node<R>
> {
	fragmented = false;
	/** @internal Only final section markup can reference its paint definitions. */
	paintTemplates?: LayoutTemplates;
	/** @internal Share nested blocks only inside the current measurement query. */
	measurementBlock?: (source: string) => string;
	/** @internal Natural sizes from this placement's preflight. */
	flexHeight?: number;
	/** @internal */
	fittedWidth?: number;
	/** @internal The enclosing grid or column will supply the available width. */
	dynamicWidth = false;
	renderedAtHeight: number | null = null;
	get breakAfter() {
		return this.settings.breakAfter ?? 'auto';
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
		if (
			this.settings.alignSelf === 'stretch' ||
			this.settings.fillLastPage ||
			this.settings.flexGrow ||
			this.settings.flexBasis
		)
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
		await this.renderer.placeNode?.(this, x, y, lastElementOfDocument);
	}

	protected async content(
		_bounded = false,
		_allocation?: string,
	): Promise<string> {
		return '';
	}
	protected get minHeightAlign() {
		return 'top';
	}

	// Metadata has no dimensions and moves with the following content at a break.
	protected get anchor() {
		return this.settings.id
			? `#metadata(none)#${targetLabel(this.settings.id)}`
			: '';
	}

	/** Generate native layout, not coordinates or pre-wrapped text. */
	async toTypst(
		last = false,
		stretchCell: boolean | 'frame' | 'fragments' = false,
		body?: string,
		marginBottom = this.flowMarginBottom,
		marginTop = this.flowMarginTop,
		measureNaturalHeight = false,
		allocation?: string | number,
		link = parseLink(this.settings.href),
	): Promise<string> {
		const { settings: s, renderer: r } = this;
		const allocatedHeight =
			typeof allocation === 'string' ? allocation : undefined;
		const boxHeight =
			allocation ??
			(last && s.fillLastPage
				? '1fr'
				: this.fixedHeight >= 0 && !measureNaturalHeight
					? this.fixedHeight
					: undefined);
		const height =
			typeof boxHeight === 'number' ? r.length(boxHeight) : boxHeight;
		const fit =
			!this.dynamicWidth &&
			s.width === 'fit-content' &&
			!(this instanceof Page);
		const borders = this.borders;
		const inset = typstInset(this.insets);
		const radii = borderRadii(s);
		const frame = stretchCell === 'frame' ? '' : this.borderFrame(radii);
		const content =
			body ??
			(await this.content(
				!!height,
				allocation === undefined ? undefined : height,
			));
		// Columns and text can also render directly in page boxes, cells and stacks.
		const anchor =
			this instanceof Column || this instanceof Text ? '' : this.anchor;
		let inner = anchor + content;
		if (
			r.remote &&
			this.fixedHeight >= 0 &&
			height &&
			allocation === undefined &&
			content &&
			!(this instanceof Image)
		)
			inner = r.remote.checkHeight(this, inner);
		const minHeight =
			(!height || allocatedHeight) &&
			!(this instanceof Row && !this.wraps.length && this.nodes.length)
				? Math.max(0, this.minHeight - this.totalInsetY)
				: 0;
		const gap = marginTop ? `#v(${r.length(marginTop)}, weak: true)\n` : '';
		const rounded = radii.some((radius) => radius > 0);
		const native = rounded && nativeRounding(borders, radii);
		const round = rounded ? `, radius: ${typstRadius(radii)}` : '';
		const fill =
			(!stretchCell ||
				s.backgroundImage ||
				(stretchCell !== 'frame' && rounded)) &&
			typstColor(s.backgroundColor);
		// In plain vertical flow the containing block already constrains text.
		// An RTL language can right-anchor a narrower auto block after wrapping.
		const natural =
			fit &&
			this instanceof Text &&
			this.canUseNaturalWidth &&
			!frame &&
			!fill &&
			!s.backgroundImage &&
			!minHeight &&
			(!height || allocation !== undefined) &&
			!s.href;
		// An unadorned paragraph or intrinsic stack can use its containing
		// column or grid track directly, without another layout region.
		if (
			!height &&
			!this.minHeight &&
			!frame &&
			!fill &&
			!s.backgroundImage &&
			!s.href &&
			inset === '0pt' &&
			this.breakAfter !== 'avoid' &&
			!marginBottom
		) {
			const inColumn =
				this.parent instanceof Column &&
				!this.parent.settings.alignItems &&
				!s.alignSelf;
			if (
				this instanceof Text &&
				this.fontBox !== undefined &&
				this.splittable &&
				this.settings.textAlign === 'left' &&
				(this.settings.alignContent ?? 'start') === 'start' &&
				((natural && inColumn) ||
					(stretchCell === true && !fit && this.parent instanceof Row))
			)
				return gap + inner;
			if (
				inColumn &&
				this instanceof Row &&
				(this.cellStack ||
					this.textGrid ||
					this.fitsPage ||
					this.stackLabels() ||
					this.hasFixedTextTracks())
			)
				return gap + inner;
		}
		const measureFit = fit && !natural && this.fittedWidth === undefined;
		const fitted = measureFit ? '#fitted-body' : inner;
		let sized = fitted;
		if (minHeight) {
			const align =
				this.minHeightAlign === 'top' ? '' : `, align: ${this.minHeightAlign}`;
			const cell =
				align && this instanceof Column ? alignedCellBody(fitted) : fitted;
			sized = `#grid(columns: (1fr, 0pt), grid.cell(breakable: ${this.splittable}${align})[${cell}], [#block(width: 0pt, height: ${minHeight}pt)])`;
			if (allocatedHeight && this instanceof Text)
				sized = `#if ${allocatedHeight} == auto [${sized}] else [${fitted}]`;
		}
		const boxWidth = fit
			? natural
				? 'auto'
				: (this.fittedWidth ?? 'fitted-width')
			: stretchCell
				? '100%'
				: this.width;
		const width = this.dynamicWidth
			? 'track'
			: typeof boxWidth === 'number'
				? r.length(boxWidth)
				: boxWidth;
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
			allocatedHeight && this.splittable
				? `breakable: ${allocatedHeight} == auto`
				: (height || !this.splittable) && 'breakable: false',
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
		const paintImage =
			s.backgroundImage && !this.measurementOnly && !r.measuringBody;
		let block: string;
		if (paintImage) {
			const layer = await backgroundLayer(r, s, this, round);
			const border = !frame
				? ''
				: rounded && !native
					? `#layout(size => { let (width: w, height: h) = size; ${roundedBorderPaint(borders, radii, false, this.paintTemplates)} })`
					: `#place(top + left, rect(width: 100%, height: 100%, ${frame}))`;
			const padded =
				inset === '0pt'
					? sized
					: `#pad(${inset.startsWith('(') ? '..' : ''}${inset})[${sized}]`;
			// The paint must span every fragment even if the content has a fixed height.
			const fragments = stretchCell === 'fragments';
			const painted = fragments
				? `#block(width: ${width}${flow})[${padded}]`
				: padded;
			block = `block(width: ${width}${fragments ? ', height: row-height, breakable: true' : flow}${fill ? `, fill: ${fill}${round}` : ''})[#pdf-lib-background[${border ? `#place(top + left)[${layer}]${border}` : layer}][${painted}]]`;
		} else if (customPaint) {
			const paint =
				!r.measuringBody && !this.measurementOnly
					? `#{ ${roundedBorderPaint(borders, radii, fill, this.paintTemplates, this.dynamicWidth ? 'track' : boxWidth, boxHeight)} }`
					: '';
			block = `context {
				let w = ${width}
				let content = block(width: w, inset: ${inset}, spacing: 0pt, breakable: false${height ? `, height: ${height}` : ''})[\n${sized}\n]
				let h = ${allocatedHeight ? `if ${allocatedHeight} == auto { measure(content).height } else { ${allocatedHeight} }` : (height ?? 'measure(content).height')}
				block(width: w${flow})[
					${paint}
					#content
				]
			}`;
		} else {
			block = separateFill
				? `block(width: ${width}${flow}, fill: ${fill}${round})[\n#block(width: ${width}, ${height ? 'height: 100%, ' : ''}inset: ${inset}, breakable: ${!height && this.splittable}, spacing: 0pt${frame ? `, ${frame}` : ''})[\n${sized}\n]\n]`
				: `block(width: ${width}${flow}${inset === '0pt' ? '' : `, inset: ${inset}`}${fill ? `, fill: ${fill}` : ''}${frame ? `, ${frame}` : fill ? round : ''})[\n${sized}\n]`;
		}
		let source = this.measurementOnly
			? `#${block}`
			: withLink(`#${block}`, link);
		// A single painted overlay has no page fragments. Use the normal
		// breakable frame when a flex child receives no extra height.
		if (
			!paintImage &&
			allocatedHeight &&
			this.splittable &&
			(customPaint || separateFill)
		) {
			const flowing = await this.toTypst(
				last,
				stretchCell,
				body,
				marginBottom,
				0,
				false,
				undefined,
				link,
			);
			source = `#if ${allocatedHeight} == auto [${flowing}] else [${source}]`;
		}
		if (
			this.dynamicWidth &&
			r.remote &&
			!(this.parent instanceof Row && this.parent.nativeFlex)
		) {
			const stretch =
				this.parent instanceof Column &&
				alignment(this.parent.settings.alignItems, s.alignSelf) === 'stretch';
			source = `#layout(region => { let track = ${r.remote.sourceWidth(this, 'region.width', stretch)}; [${source}] })`;
		}
		if (measureFit) {
			const cap = r.length(
				Math.min(this.maxWidth, this.parent?.innerWidth ?? Infinity),
			);
			const intrinsic = this instanceof Text && r.remote?.labelSize(this);
			const fittedWidth = `calc.min(${cap}, ${intrinsic ? intrinsic.points('width') : `measure(block(inset: ${inset}, fitted-body)).width`})`;
			source = `#context { let fitted-body = [${inner}]; let fitted-width = ${fittedWidth}; [${source}] }`;
		}
		// Allocated heights refer to bindings local to the enclosing flex item.
		if (this.measurementBlock && !allocatedHeight)
			return gap + this.measurementBlock(source);
		return gap + source;
	}

	borderFrame(radii = borderRadii(this.settings)): string {
		const resolved = this.borders;
		if (!resolved.top && !resolved.right && !resolved.bottom && !resolved.left)
			return '';
		const borders = Object.entries(resolved);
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

	constructor({ skipIfEmpty = true }: PageBreakSettings = {}) {
		super();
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
	templates?: LayoutTemplates;
	protected children: Node[] = [];
	constructor(settings: ColumnSettings = {}) {
		super(settings);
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

	addNode(node: Node, native = false): this {
		if (!native) applyColumnBasis(node, this);
		this.children.push(node.setParent(this));
		return this;
	}
	addNodes(nodes: Node[]): this {
		for (const node of nodes) this.addNode(node);
		return this;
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
					(node.fixedHeight >= 0
						? node.fixedHeight
						: (node.flexHeight ?? node.height)) +
					this.#gapBefore(node, children[i - 1]),
				this.totalInsetY,
			),
		);
	}
	/** @internal An invalid cell can leave its grid without a measured height. */
	measuredStackHeight(
		children: readonly Node[],
		heights: ReadonlyMap<Node, number>,
	) {
		let total = this.totalInsetY;
		for (const [i, child] of children.entries()) {
			const height =
				child.fixedHeight >= 0 ? child.fixedHeight : heights.get(child);
			if (height === undefined) return;
			total += height + this.#gapBefore(child, children[i - 1]);
		}
		return total;
	}
	protected get hasBodyContent() {
		return this.children.some((node) => !node.emptyFlowBox);
	}
	get bodyDescendants() {
		return this.children.flatMap((node) => [node, ...node.bodyDescendants]);
	}
	async prepareForRender() {
		return this.renderer.prepareColumn(this, this.children);
	}
	protected get minHeightAlign() {
		return this.settings.justifyContent === 'center'
			? 'horizon'
			: this.settings.justifyContent === 'end'
				? 'bottom'
				: 'top';
	}
	get needsHeight() {
		return (
			(this.settings.justifyContent &&
				this.settings.justifyContent !== 'start') ||
			this.children.some(
				(n) => n.settings.flexGrow || n.settings.marginTop === 'auto',
			)
		);
	}
	#alignChild(node: Node, body: string) {
		const align = alignment(this.settings.alignItems, node.settings.alignSelf);
		if (align === 'center' || align === 'end')
			return `#align(${align === 'center' ? 'center' : 'right'})[${body}]`;
		return body;
	}
	// A grid track can provide both the width and padding of a plain text card.
	cardContent(inset: string) {
		if (
			this.constructor !== Column ||
			!this.splittable ||
			this.needsHeight ||
			this.minHeight ||
			this.flowMarginTop ||
			this.flowMarginBottom ||
			this.breakAfter !== 'auto' ||
			this.settings.backgroundColor ||
			this.settings.backgroundImage ||
			this.settings.href ||
			this.borderFrame() ||
			typstInset(this.insets) !== inset ||
			!this.children.length ||
			(this.settings.rowGap ?? this.settings.gap) ||
			this.settings.alignItems ||
			!this.children.every(
				(child): child is Text =>
					child instanceof Text &&
					child.plainText &&
					child.splittable &&
					child.canUseNaturalWidth &&
					child.settings.width === 'fit-content' &&
					!child.settings.alignSelf &&
					child.fontBox !== undefined,
			)
		)
			return;
		return `[${this.anchor}${this.children.map((child) => child.textLayout()).join('\n')}]`;
	}
	get canUsePageBox() {
		return (
			this.templates !== undefined && this.plainPageColumn && !this.hasFlowBreak
		);
	}
	get plainPageColumn() {
		return (
			this.constructor === Column &&
			this.splittable &&
			!this.minHeight &&
			!this.settings.fillLastPage &&
			!this.settings.href &&
			!this.settings.backgroundColor &&
			!this.settings.backgroundImage &&
			this.breakAfter === 'auto' &&
			this.width === this.renderer.contentWidth &&
			!this.totalInsetX &&
			!this.totalInsetY
		);
	}
	/** @internal The enclosing page or grid cell can supply the box directly. */
	async content(bounded = false, allocation?: string): Promise<string> {
		return this.anchor + (await this.#columnBody(bounded, allocation));
	}
	async #columnBody(bounded: boolean, allocation?: string): Promise<string> {
		const nodes = this.children.filter((node) => !node.emptyFlowBox);
		// A row already constrains each column. Keep the zero spacing that the
		// individual text blocks would have supplied, local to this column.
		if (
			this.parent instanceof Row &&
			!bounded &&
			!this.needsHeight &&
			!this.minHeight &&
			nodes.length > 1 &&
			!(this.settings.rowGap ?? this.settings.gap) &&
			nodes.every(
				(node): node is Text =>
					node instanceof Text &&
					node.plainText &&
					node.splittable &&
					node.canUseNaturalWidth &&
					node.settings.width === 'fit-content' &&
					(alignment(this.settings.alignItems, node.settings.alignSelf) ??
						'start') === 'start',
			)
		)
			return `#set par(spacing: 0pt)\n${nodes.map((node) => node.textLayout()).join('\n')}`;
		const minimum = Math.max(0, this.minHeight - this.totalInsetY);
		const grow =
			bounded || minimum > 0
				? nodes.reduce((sum, n) => sum + (n.settings.flexGrow ?? 0), 0)
				: 0;
		const distribute =
			grow ||
			(!bounded &&
				minimum &&
				nodes.length &&
				(this.settings.justifyContent === 'space-between' ||
					nodes.some((n) => n.settings.marginTop === 'auto')));
		const auto =
			bounded && !grow && nodes.some((n) => n.settings.marginTop === 'auto');
		const justify = bounded && !grow && !auto && this.settings.justifyContent;
		const spacer = '#v(1fr)\n';
		const gaps = nodes.map((node, i) => this.#gapBefore(node, nodes[i - 1]));
		// Preflight already knows these bases. Only a parent allocation or an
		// unknown natural height needs a layout callback in the final document.
		let extra = 0;
		if (
			grow &&
			bounded &&
			!allocation &&
			!this.settings.fillLastPage &&
			this.fixedHeight >= 0
		) {
			let free = this.fixedHeight - this.totalInsetY;
			for (const [i, node] of nodes.entries()) {
				const natural = node.flexHeight ?? node.fixedHeight;
				if (natural < 0) {
					free = 0;
					break;
				}
				free -= gaps[i] + Math.max(natural, node.minHeight);
			}
			if (free > 0) extra = free / grow;
		}
		const parts = await Promise.all(
			nodes.map(async (node, i) => {
				const flexible = grow && node.settings.flexGrow;
				const height = !flexible
					? undefined
					: extra
						? Math.max(node.flexHeight ?? node.fixedHeight, node.minHeight) +
							extra * flexible
						: 'allocated';
				let part = await node.toTypst(
					false,
					false,
					undefined,
					0,
					distribute && !extra ? 0 : gaps[i],
					false,
					height,
				);
				if (this.templates && !height && part)
					part = this.templates.repeat(part);
				return (
					((auto && node.settings.marginTop === 'auto') ||
					(i && justify === 'space-between')
						? spacer
						: '') + this.#alignChild(node, part)
				);
			}),
		);
		if (!distribute || extra)
			return (
				(justify === 'center' || justify === 'end' ? spacer : '') +
				parts.join('\n') +
				(justify === 'center' ? `\n${spacer}` : '')
			);
		return distributeHeight(
			nodes,
			parts,
			gaps,
			minimum,
			bounded,
			grow,
			this,
			allocation,
		);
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
				} else if (chunk) current.push(this.#alignChild(node, chunk));
			}
			previous = current.length ? node : undefined;
		}
		flush();
		const firstContent = fragments.findIndex(Array.isArray);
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
							(i === firstContent ? this.anchor : '') + nodes.join('\n'),
							i === fragments.length - 1 ? marginBottom : 0,
							i === 0 ? marginTop : 0,
						),
			),
		);
	}
}

/** A top-level column occupying exactly one page. */
export class Page extends Column {
	constructor(settings: PageSettings = {}) {
		super(settings);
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
	/** @internal Last position where the natural row fits without a page break. */
	latestGridStart?: number;
	/** @internal The standalone compiler must check each line after resolving its tracks. */
	remoteFit?: boolean[];
	/** @internal Distance between successive grid regions, excluding repeated insets. */
	gridPageHeight?: number;
	templates?: LayoutTemplates;
	/** @internal Native text measurements proved this row fits on the current page. */
	fitsPage = false;
	/** @internal A grid cell can use the same worker measurements for content and height. */
	cellStack?: { source: string; index: number; height: number };
	/** @internal Precomputed remote row layouts for definite containing widths. */
	flexLabelHeight?: string;
	textGrid?: string;
	// A lone full-width column sets the row's natural height itself. There is
	// no sibling to stretch against, and no need for a grid to fragment it.
	private flowsDirectly(node: Node) {
		return (
			this.nodes.length === 1 &&
			this.splittable &&
			!this.minHeight &&
			!this.settings.flexGrow &&
			!this.settings.fillLastPage &&
			!(this.parent instanceof Row) &&
			node instanceof Column &&
			node.constructor === Column &&
			node.splittable &&
			node.settings.width !== 'fit-content' &&
			node.width === this.innerWidth &&
			!node.settings.backgroundColor &&
			!node.settings.backgroundImage &&
			!node.borderFrame() &&
			alignment(this.settings.alignItems, node.settings.alignSelf) === 'stretch'
		);
	}
	needsCellHeight(node: Node) {
		return (
			this.needsTrackHeight(node) &&
			!node.fragmented &&
			alignment(this.settings.alignItems, node.settings.alignSelf) === 'stretch'
		);
	}
	private needsTrackHeight(node: Node) {
		if (node.settings.backgroundImage) return true;
		// Plain, top-aligned text can flow directly in the grid without knowing the track height.
		if (!this.minHeight && node instanceof Text && node.plainText) return false;
		// The grid paints a rectangular fill across the whole track. Padding
		// alone doesn't require a second pass to stretch the text block.
		if (
			!this.minHeight &&
			node instanceof Text &&
			node.splittable &&
			!node.minHeight &&
			!node.settings.href &&
			node.settings.writingMode === 'horizontal-tb' &&
			(!node.settings.alignContent || node.settings.alignContent === 'start') &&
			!node.borderFrame() &&
			!borderRadii(node.settings).some((radius) => radius > 0)
		)
			return false;
		if (this.flowsDirectly(node)) return false;
		// An unpainted column with no vertical distribution uses only its natural height.
		if (
			node instanceof Column &&
			node.constructor === Column &&
			node.splittable &&
			!node.needsHeight &&
			!node.settings.href &&
			!node.settings.backgroundColor &&
			!node.borderFrame()
		)
			return false;
		return (
			this.nodes.length > 1 ||
			this.minHeight > 0 ||
			(node instanceof Column && node.needsHeight) ||
			node instanceof Row
		);
	}
	private get stretchBorder() {
		if (!this.splittable) return true;
		if (this.nodes.some((node) => node.splittable)) return false;
		return this.nodes.some((node) => {
			const s = node.settings;
			if (alignment(this.settings.alignItems, s.alignSelf) !== 'stretch')
				return false;
			return (
				node.borderFrame() ||
				(s.backgroundColor && borderRadii(s).some((radius) => radius > 0))
			);
		});
	}
	nodes: Node[] = [];
	wraps: Row[] = [];
	constructor(settings: RowSettings = {}) {
		super(rowSettings(settings));
	}
	get layoutChildren(): readonly Node[] {
		return this.nodes;
	}
	get splittable() {
		return (
			(this.settings.breakInside ?? 'auto') === 'auto' && this.fixedHeight < 0
		);
	}
	addNode(node: Node): this {
		this.nodes.push(node.setParent(this));
		return this;
	}
	addNodes(nodes: Node[] = []): this {
		for (const node of nodes) this.addNode(node);
		return this;
	}
	get height(): number {
		const height = this.wraps.length
			? this.wraps.reduce((sum, row) => sum + row.height, 0) +
				(this.wraps.length - 1) * this.settings.rowGap
			: Math.max(0, ...this.nodes.map((node) => node.totalHeight));
		return Math.max(this.minHeight, height + this.totalInsetY);
	}
	/** @internal Fixed columns set the track height independently of their contents. */
	get hasFixedColumns(): boolean {
		return (
			this.constructor === Row &&
			this.settings.width !== 'fit-content' &&
			!this.wraps.length &&
			this.nodes.length > 1 &&
			this.nodes.every(
				(child) =>
					child instanceof Column &&
					child.constructor === Column &&
					child.settings.width !== 'fit-content' &&
					child.fixedHeight > 0 &&
					!child.flowMarginTop &&
					!child.flowMarginBottom &&
					!this.needsCellHeight(child),
			)
		);
	}
	protected get hasBodyContent() {
		return this.nodes.some((node) => !node.emptyFlowBox);
	}
	/** @internal */
	nativeFlex = false;
	async prepareForRender() {
		return this.renderer.prepareRow(this);
	}
	/** @internal Group resolved tracks into lines. */
	wrap() {
		this.wraps = [];
		if (this.settings.flexWrap !== 'wrap') return;
		let used = 0;
		const width = this.innerWidth;
		for (const node of this.nodes) {
			let row = this.wraps.at(-1);
			const childWidth = node.width;
			if (!row || used + this.settings.columnGap + childWidth > width + 1e-8) {
				row = new Row({
					...this.settings,
					width,
					minHeight: 0,
					height:
						typeof this.settings.height === 'number'
							? this.settings.height
							: undefined,
					flexWrap: 'nowrap',
					paddingLeft: 0,
					paddingRight: 0,
					paddingTop: 0,
					paddingBottom: 0,
				}).attach(this.renderer);
				this.wraps.push(row);
				used = 0;
			}
			used += childWidth + (row.nodes.length ? this.settings.columnGap : 0);
			row.nodes.push(node);
		}
		if (this.wraps.length === 1) this.wraps = [];
	}
	remainingWidth(tracks = this.nodes) {
		return (
			this.innerWidth -
			tracks.reduce(
				(sum, node) => sum + node.width,
				(tracks.length - 1) * this.settings.columnGap,
			)
		);
	}
	// A grid whose absolute tracks fill the row already sets its own width.
	// Keep the surrounding block for flexible spacers and aligned rows.
	hasFixedTextTracks() {
		return (
			this.splittable &&
			!this.renderer.lang &&
			this.nodes.length > 1 &&
			this.settings.flexWrap !== 'wrap' &&
			this.settings.justifyContent !== 'center' &&
			this.settings.justifyContent !== 'end' &&
			this.nodes.every((node) => node instanceof Text && node.canStack) &&
			Math.abs(this.remainingWidth()) <= 1e-8
		);
	}
	// A horizontal stack cannot split across pages or distribute spare space.
	stackLabels() {
		if (this.fragmented || this.minHeight || this.settings.flexWrap === 'wrap')
			return;
		let container: Row | Column = this;
		while (container.settings.breakInside !== 'avoid') {
			const parent: Node | null = container.parent;
			if (!(parent instanceof Column || parent instanceof Row)) return;
			container = parent;
		}
		const labels: Text[] = [];
		let width = (this.nodes.length - 1) * this.settings.columnGap;
		for (const node of this.nodes) {
			if (!(node instanceof Text) || !node.canStack) return;
			const align = alignment(
				this.settings.alignItems,
				node.settings.alignSelf,
			);
			if (align !== 'stretch' && align !== 'start') return;
			labels.push(node);
			width += node.width;
		}
		if (Math.abs(width - this.innerWidth) > 1e-8) return;
		// Grid follows the document language; stack requires an explicit direction.
		if (!this.renderer.usesLatinDirection) return;
		return labels;
	}
	get fittedLabel() {
		const [only] = this.nodes;
		if (this.flexLabelHeight && only instanceof Text) return only;
		if (
			this.nodes.length === 1 &&
			only instanceof Text &&
			only.plainText &&
			only.intrinsicSize &&
			only.fittedWidth === only.intrinsicSize.width &&
			only.settings.textAlign === 'left' &&
			!this.minHeight &&
			this.settings.justifyContent !== 'center' &&
			this.settings.justifyContent !== 'end'
		)
			return only;
		return undefined;
	}
	// Reuse one set of tracks only when every flex line has the same geometry.
	private cardGrid() {
		const tracks = this.wraps[0].nodes;
		if (
			!(tracks[0] instanceof Column) ||
			tracks.length < 2 ||
			!this.splittable ||
			this.minHeight ||
			Math.abs(this.remainingWidth(tracks)) > 1e-8 ||
			this.wraps.some((line) => line.nodes.length !== tracks.length)
		)
			return;
		const inset = typstInset(tracks[0].insets);
		const cells: string[] = [];
		for (const [i, node] of this.nodes.entries()) {
			if (
				!(node instanceof Column) ||
				node.settings.width === 'fit-content' ||
				node.width !== tracks[i % tracks.length].width
			)
				return;
			const align = alignment(
				this.settings.alignItems,
				node.settings.alignSelf,
			);
			if (align !== 'stretch' && align !== 'start') return;
			const cell = node.cardContent(inset);
			if (!cell) return;
			cells.push(cell);
		}
		const widths = tracks.map((node) => this.renderer.length(node.width));
		const grid = `#grid(columns: (${widths.join(', ')}), inset: ${inset}, column-gutter: ${this.renderer.length(this.settings.columnGap)}, row-gutter: ${this.renderer.length(this.settings.rowGap)}, ${cells.join(', ')})`;
		return this.templates?.repeat(grid) ?? grid;
	}
	protected async content(
		bounded = false,
		allocation?: string,
	): Promise<string> {
		if (this.renderer.measuringBody && !bounded && this.hasFixedColumns)
			return `#block(height: ${this.renderer.length(this.height - this.totalInsetY)})`;
		if (this.wraps.length) {
			const cards = !bounded && this.cardGrid();
			if (cards) return cards;
			for (const wrap of this.wraps) wrap.templates = this.templates;
			const lines = await Promise.all(this.wraps.map((wrap) => wrap.content()));
			return lines.join(
				this.settings.rowGap
					? `\n#v(${this.renderer.length(this.settings.rowGap)}, weak: true)\n`
					: '\n',
			);
		}
		if (!this.nodes.length) return '';
		if (this.cellStack) return this.cellStack.source;
		if (this.textGrid && !bounded) {
			const templates =
				this.parent instanceof Column ? this.parent.templates : this.templates;
			return templates ? templates.use(this.textGrid) : this.textGrid;
		}
		const flow = !bounded && this.splittable && !this.renderer.measuringBody;
		const costs = flow ? '#set text(costs: (widow: 0%, orphan: 0%))\n' : '';
		if (!this.nativeFlex && !bounded && this.flowsDirectly(this.nodes[0])) {
			const body = await this.nodes[0].toTypst(false, true);
			return costs ? `#[${costs}${body}]` : body;
		}
		// A single fitted label has no sibling tracks. The row's own block
		// supplies the vertical space for alignment when flex allocates a height.
		const only = this.fittedLabel;
		if (only) {
			const align = alignment(
				this.settings.alignItems,
				only.settings.alignSelf,
			);
			const body = only.textLayout();
			if (bounded && (align === 'center' || align === 'end'))
				return `#align(${align === 'center' ? 'horizon' : 'bottom'})[${body}]`;
			return body;
		}
		const labels = !this.nativeFlex && !bounded && this.stackLabels();
		if (labels || (!bounded && this.fitsPage)) {
			const items = labels
				? labels.map((label) => label.stackItem())
				: await Promise.all(
						this.nodes.map(async (node) => `[${await node.toTypst()}]`),
					);
			const stack = `#stack(dir: ltr, spacing: ${this.renderer.length(this.settings.columnGap)}, ${items.join(', ')})`;
			return this.fitsPage && this.templates
				? this.templates.repeat(stack)
				: stack;
		}
		const spread =
			!this.nativeFlex &&
			this.settings.justifyContent === 'space-between' &&
			(this.nodes.some((node) => node.settings.width === 'fit-content') ||
				this.remainingWidth() > 1e-8);
		const tracks: string[] = [];
		const cells: string[] = [];
		const intrinsic =
			!bounded &&
			this.splittable &&
			this.nodes.some((node) => node instanceof Text && node.intrinsicSize) &&
			this.nodes.every(
				(node) => node instanceof Text && node.canStack && node.splittable,
			);
		const compact =
			intrinsic &&
			this.nodes.every((node) => node instanceof Text && node.compactParagraph);
		// A nonbreaking cell would prevent even its siblings from continuing on the next page.
		const fragmented =
			this.fragmented || this.nodes.some((node) => node.fragmented);
		const checkFit =
			flow &&
			!fragmented &&
			(this.remoteFit !== undefined || this.latestGridStart !== undefined);
		const canSplitCell =
			flow &&
			(this.remoteFit || this.gridPageHeight !== undefined) &&
			(fragmented || checkFit);
		let needsRowHeight = false;
		const stretchBorder = this.stretchBorder;
		for (const node of this.nodes) {
			if (spread && tracks.length) {
				tracks.push('1fr');
				cells.push('[]');
			}
			if (!this.nativeFlex)
				tracks.push(
					node.settings.width === 'fit-content'
						? 'auto'
						: this.renderer.length(node.width),
				);
			const align = alignment(
				this.settings.alignItems,
				node.settings.alignSelf,
			);
			const stretch = align === 'stretch';
			const vertical =
				align === 'center'
					? ', align: horizon'
					: align === 'end'
						? ', align: bottom'
						: '';
			const borders = node.borders;
			const radii = borderRadii(node.settings);
			const frame =
				stretch && stretchBorder && !node.settings.backgroundImage
					? node.borderFrame(radii)
					: '';
			const rounded = radii.some((radius) => radius > 0);
			const fill =
				stretch && !node.settings.backgroundImage
					? typstColor(node.settings.backgroundColor)
					: undefined;
			// Only a nonfragmenting cell exposes its final height to layout().
			// Grid also calls the overlay while probing its unbounded natural size.
			const hasOverlay = frame || (rounded && stretchBorder && fill);
			const overlay =
				this.renderer.measuringBody || this.measurementOnly
					? ''
					: rounded && stretchBorder && (fill || frame)
						? `#layout(size => {
					let (width: w, height: h) = size
					if w / 1pt < calc.inf and h / 1pt < calc.inf {
						${nativeRounding(borders, radii) ? `place(top + left, rect(width: w, height: h, fill: ${fill || 'none'}, ${frame || `stroke: none, radius: ${typstRadius(radii)}`}))` : roundedBorderPaint(borders, radii, fill, this.paintTemplates)}
					}
				})\n`
						: frame
							? `#layout(size => place(top + left, rect(width: size.width, height: size.height, ${frame})))\n`
							: '';
			const fillHeight =
				!fragmented &&
				stretch &&
				(bounded ||
					(node instanceof Image && !!node.settings.objectFit) ||
					this.needsTrackHeight(node));
			const splitImage =
				canSplitCell && stretch && node.settings.backgroundImage;
			const cellLink =
				canSplitCell && stretch && !splitImage
					? parseLink(node.settings.href)
					: null;
			if (splitImage || cellLink) needsRowHeight = true;
			const breakable =
				fillHeight && checkFit
					? 'split-row'
					: this.splittable && !stretchBorder && !fillHeight;
			const body =
				intrinsic &&
				!node.settings.backgroundImage &&
				stretch &&
				!fillHeight &&
				node instanceof Text &&
				(node.intrinsicSize || node.settings.flexGrow)
					? node.textLayout(node.lines, compact ? 'inline' : 'auto')
					: await node.toTypst(
							false,
							splitImage ? 'fragments' : hasOverlay ? 'frame' : stretch,
							undefined,
							node.flowMarginBottom,
							node.flowMarginTop,
							false,
							fillHeight ? 'cell-height' : undefined,
							cellLink ? null : undefined,
						);
			const natural = node.fixedHeight >= 0 ? `${node.fixedHeight}pt` : 'auto';
			let cell = fillHeight
				? `#layout(size => { let cell-height = if ${checkFit ? 'not split-row and ' : ''}size.height / 1pt < calc.inf { size.height } else { ${natural} }; [${body}] })`
				: body;
			if (cellLink) {
				const width = node.settings.width === 'fit-content' ? 'auto' : '100%';
				cell = withLink(
					`#block(width: ${width}, height: row-height, breakable: true)[${cell}]`,
					cellLink,
				);
			}
			const background = stretch && !rounded && fill ? `, fill: ${fill}` : '';
			cells.push(
				breakable === true && !bounded && !vertical && !background
					? `[${overlay}${cell}]`
					: `grid.cell(breakable: ${breakable}${vertical}${background})[${overlay}${vertical ? alignedCellBody(cell) : cell}]`,
			);
		}
		if (this.nativeFlex && this.renderer.remote) {
			const body = this.renderer.remote.rowSource(
				this,
				cells,
				bounded,
				checkFit,
				needsRowHeight,
				allocation,
			);
			const grid =
				this.templates && !allocation ? this.templates.use(body) : body;
			return costs ? `#[${costs}${grid}]` : grid;
		}
		// A flexible spacer track has a gutter on each side.
		const gutter = spread
			? this.settings.columnGap / 2
			: this.settings.columnGap;
		const { justifyContent } = this.settings;
		const shifted = justifyContent === 'center' || justifyContent === 'end';
		let spacing = this.renderer.length(gutter);
		const minimum =
			bounded && !allocation ? 0 : this.minHeight - this.totalInsetY;
		if (shifted || minimum > 0) {
			const gutters = Array(tracks.length - 1).fill(spacing);
			if (minimum > 0) {
				tracks.push('0pt');
				cells.push(`[#block(width: 0pt, height: ${minimum}pt)]`);
				gutters.push('0pt');
			}
			if (shifted) {
				tracks.unshift('1fr');
				cells.unshift('[]');
				gutters.unshift('0pt');
			}
			if (justifyContent === 'center') {
				tracks.push('1fr');
				cells.push('[]');
				gutters.push('0pt');
			}
			spacing = `(${gutters.join(', ')},)`;
		}
		const rows = allocation
			? `rows: (if ${allocation} == auto { auto } else { 100% },), `
			: bounded
				? 'rows: (100%,), '
				: '';
		let tracksGrid = `#grid(${rows}columns: (${tracks.join(', ')},), column-gutter: ${spacing}, ${cells.join(', ')})`;
		// Breakable cells see the page region, not the final track height. Use the
		// grid's end position to span exactly its fragments, including empty ones.
		if (needsRowHeight)
			tracksGrid = `#context {
			let start = here()
			let marker = query(<pdf-lib-row-end>).find(it => it.value == start)
			let row-height = if marker == none ${checkFit ? 'or not split-row' : ''} { auto } else {
				let end = marker.location()
				end.position().y - start.position().y + (end.page() - start.page()) * ${this.gridPageHeight}pt
			}
			[${tracksGrid}#metadata(start) <pdf-lib-row-end>]
		}`;
		const content = compact
			? `#[#set par(leading: 0pt)\n${tracksGrid}]`
			: tracksGrid;
		const grid = checkFit
			? `#context { let split-row = here().position().y > ${this.latestGridStart}pt; [${costs}${content}] }`
			: costs
				? `#[${costs}${content}]`
				: content;
		// Allocated rows refer to a local height binding in the enclosing flex item.
		if (bounded || !this.templates) return grid;
		return this.nodes.some((node) => node instanceof Column)
			? this.templates.repeat(grid)
			: this.templates.use(grid);
	}
}

export class Text extends Node {
	declare settings: Resolved<TextSettings>;
	intrinsicSize?: { width: number; height: number };
	fontBox?: number;
	readonly #literal: string;
	private get text() {
		return (
			this.settings.pageParts?.map((part) => part.text).join('') ??
			this.#literal
		);
	}

	#inheritBottomMargin: boolean;
	constructor(text: string, settings: TextSettings = {}) {
		super(textSettings(settings));
		this.#inheritBottomMargin = settings.marginBottom === undefined;
		this.#literal = transformText(text, settings);
	}
	protected onAttach(renderer: Renderer) {
		applyTextDefaults(this.settings, renderer, this.#inheritBottomMargin);
		if (this.#limited) renderer.usesTextLimit = true;
	}
	get limitsHeight() {
		return (
			(this.settings.textOverflow !== undefined ||
				this.settings.lineClamp !== undefined) &&
			this.fixedHeight >= 0 &&
			this.settings.writingMode === 'horizontal-tb' &&
			!this.settings.pageParts &&
			!this.settings.linkFactory
		);
	}
	get #limited() {
		return (
			this.settings.lineClamp !== undefined ||
			this.settings.whiteSpace === 'nowrap' ||
			!!this.settings.letterSpacing ||
			this.settings.textOverflow !== undefined
		);
	}
	/** @internal In bundled Source Sans, even the widest printable ASCII glyph
	 * plus kerning fits within two em. Short words need no emergency break probe. */
	wordsFit(lines: string[], width: number) {
		const s = this.settings;
		if (
			typeof s.width !== 'number' ||
			!this.renderer.isBundledFont(this.renderer.fontFamily(s.fontFamily, s))
		)
			return false;
		const bound = 2 * this.#fontSize + Math.max(0, s.letterSpacing ?? 0);
		return lines.every(
			(line) =>
				/^[ -~]*$/.test(line) &&
				line.split(' ').every((word) => word.length * bound <= width),
		);
	}
	/** @internal Typst verifies the estimate with the actual shaped text. */
	limitWidths?: ReadonlyMap<string, { width: number }>;
	get limitLabel() {
		const s = this.settings;
		// Only estimate ordinary Latin paragraphs. Complex clusters, custom
		// fonts and hard breaks go straight to the native layout search.
		if (
			this.#limited &&
			(s.lineClamp || this.limitsHeight || s.whiteSpace === 'nowrap') &&
			!s.pageParts &&
			!s.linkFactory &&
			/^[\p{Script=Latin}\d\p{P} ]+$/u.test(this.#literal) &&
			this.renderer.isBundledFont(this.renderer.fontFamily(s.fontFamily, s))
		)
			return this.#literal;
		return undefined;
	}
	#limitHint(width: number) {
		const widths = this.limitWidths;
		if (!widths) return 0;
		const s = this.settings;
		let lines = s.whiteSpace === 'nowrap' ? 1 : (s.lineClamp ?? Infinity);
		if (this.limitsHeight)
			lines = Math.min(
				lines,
				Math.floor(
					(this.fixedHeight - this.totalInsetY + this.leading + 0.001) /
						this.lineAdvance,
				),
			);
		const marker =
			s.textOverflow === 'ellipsis' ? (widths.get('…')?.width ?? 0) : 0;
		if (lines < 1) return 0;
		let used = 0;
		let word = 0;
		let index = 0;
		for (const char of this.#literal) {
			const advance = (widths.get(char)?.width ?? 0) + (s.letterSpacing ?? 0);
			word = char === ' ' ? 0 : word + advance;
			used += advance;
			if (lines === 1 && used + marker > width) return index;
			if (used > width) {
				lines--;
				used = word;
			}
			index++;
		}
		return 0;
	}
	get #fontSize() {
		return this.settings.fontSize ?? this.renderer.fontSize;
	}
	get lineAdvance() {
		return (
			this.#fontSize * (this.settings.lineHeight ?? this.renderer.lineHeight)
		);
	}
	get leading() {
		return (
			this.#fontSize *
			bundledLeading(
				this.settings,
				this.settings.lineHeight ?? this.renderer.lineHeight,
			)
		);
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
			this.renderer.usesLatinDirection &&
			!this.settings.lang &&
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
			(this.#fontSize * (this.settings.lineHeight ?? this.renderer.lineHeight))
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
				...this.lines.map((line) => [...line].length * this.#fontSize * 0.53),
			) + this.totalInsetX,
		);
	}
	protected get minHeightAlign() {
		if (this.settings.writingMode === 'sideways-lr')
			return this.settings.textAlign === 'right'
				? 'top'
				: this.settings.textAlign === 'center'
					? 'horizon'
					: 'bottom';
		return { start: 'top', center: 'horizon', end: 'bottom' }[
			this.settings.alignContent ?? 'start'
		];
	}
	protected async content(bounded = false): Promise<string> {
		if (!this.text) return this.anchor;
		let layout = this.textLayout();
		// The natural-size probe omits the outer height, but rotated lines still wrap at it.
		if (
			!bounded &&
			this.fixedHeight >= 0 &&
			this.settings.writingMode === 'sideways-lr'
		)
			layout = `#block(height: ${Math.max(0, this.fixedHeight - this.totalInsetY)}pt, spacing: 0pt)[${layout}]`;
		const level = this.settings.headingLevel;
		return level === undefined
			? layout
			: `#show heading: set block(above: 0pt, below: 0pt, sticky: false)\n#heading(level: ${level})[${layout}]`;
	}
	/** @internal Only trimmed edges need font metrics for a single line. */
	lineProbe() {
		if (!this.text.trim()) return;
		if (this.fontBox !== undefined) return this.fontBox;
		if (
			!textEdges(this.settings) &&
			!this.settings.pageParts &&
			!this.settings.linkFactory
		)
			return this.lineAdvance;
		return this.textLayout(['I']);
	}
	get canStack() {
		return (
			typeof this.settings.width === 'number' &&
			this.width > 0 &&
			this.plainText
		);
	}
	get plainText() {
		const s = this.settings;
		return (
			!this.#limited &&
			this.constructor === Text &&
			this.breakAfter === 'auto' &&
			this.text.trim() !== '' &&
			!/[\r\n]/.test(this.text) &&
			s.writingMode === 'horizontal-tb' &&
			(!s.alignContent || s.alignContent === 'start') &&
			!s.headingLevel &&
			!s.href &&
			!s.backgroundColor &&
			!s.backgroundImage &&
			typstInset(this.insets) === '0pt' &&
			!this.flowMarginTop &&
			!this.flowMarginBottom &&
			!this.minHeight &&
			this.fixedHeight < 0
		);
	}
	stackItem() {
		if (this.intrinsicSize?.width === this.width)
			return `[${this.textLayout(this.lines, 'inline')}]`;
		return `[#block(width: ${this.renderer.length(this.width)})[${this.textLayout(this.lines, 'paragraph')}]]`;
	}
	get plainLabel() {
		return /[\r\n\u2028\u2029]/.test(this.text)
			? undefined
			: this.plainParagraph;
	}
	get simpleParagraph() {
		const s = this.settings;
		if (
			this.#limited ||
			s.lang ||
			s.headingLevel ||
			s.href ||
			s.writingMode !== 'horizontal-tb' ||
			typstInset(this.insets) !== '0pt' ||
			!this.text.trim() ||
			!this.renderer.isBundledFont(
				this.renderer.fontFamily(s.fontFamily, s, this.warnings),
			)
		)
			return undefined;
		return this.text;
	}
	get plainParagraph() {
		if (!this.simpleParagraph) return undefined;
		// An aligned ancestor positions the natural-width block, not its lines.
		for (let node: Node = this; node.parent; node = node.parent) {
			if (node.parent instanceof Column) {
				const align = alignment(
					node.parent.settings.alignItems,
					node.settings.alignSelf,
				);
				if (align === 'center' || align === 'end') return undefined;
			}
		}
		return this.text;
	}
	fitLabel(size: { width: number; height: number }) {
		const cap = Math.min(this.maxWidth, this.availableWidth);
		this.settings.width = Math.min(size.width, cap);
		this.intrinsicSize = size.width <= cap ? size : undefined;
		this.fontBox = size.height;
	}
	/** @internal Return the fitted width directly instead of laying out the fitted block again. */
	widthProbe() {
		const s = this.settings;
		if (
			!this.text ||
			s.headingLevel ||
			s.href ||
			s.writingMode !== 'horizontal-tb'
		)
			return;
		const body = `[${this.textLayout()}]`;
		const inset = typstInset(this.insets);
		const box = inset === '0pt' ? body : `block(inset: ${inset}, ${body})`;
		const cap = this.renderer.length(
			Math.min(this.maxWidth, this.availableWidth),
		);
		return `pdf-lib-fit(${cap}, ${box})`;
	}
	get compactParagraph() {
		return this.fontBox !== undefined && this.settings.textAlign === 'left';
	}
	textLayout(
		lines = this.lines,
		mode: 'inline' | 'paragraph' | 'auto' | 'measure' = 'auto',
	) {
		const s = this.settings;
		let literal = lines.map((line) => `#${quoted(line)}`).join('#linebreak()');
		if (mode !== 'measure' && s.pageParts) {
			const width =
				s.width === 'fit-content'
					? Math.min(this.maxWidth, this.availableWidth) - this.totalInsetX
					: this.innerWidth;
			const trimmed = !!textEdges(s);
			const wrapTitle =
				trimmed &&
				s.pageParts.some(
					(part) => part.href && !part.pageField && /[ \t\n]/.test(part.text),
				);
			const body = s.pageParts
				.map(({ text, href, pageField }) => {
					// Link the box, not the glyphs: native inline links add padding.
					if (href && trimmed) {
						const target = targetLabel(href.slice(1));
						if (pageField)
							return `#link(${target}, box(${pageExpression(pageField)}))`;
						return `#pdf-lib-title(${target}, ${quoted(text.replaceAll('\r\n', '\n'))}, ${wrapTitle ? 'wrap' : 'false'})`;
					}
					const value = pageField
						? `#(${pageExpression(pageField)})`
						: text
								.split(/\r?\n/)
								.map((line) => `#${quoted(line)}`)
								.join('#linebreak()');
					return withLink(value, href ?? null);
				})
				.join('');
			if (wrapTitle) {
				// A prefix or page number can push a title onto another line.
				const wrap =
					this.dynamicWidth ||
					s.pageParts.some((part) => part.text.includes('\n'));
				literal = wrap
					? `#context { let wrap = true; [${body}] }`
					: `#context {
					let row(wrap) = [${body}]
					let single = row(false)
					if measure(single).width > ${width}pt { row(true) } else { single }
				}`;
			} else
				literal = s.wrapReferences
					? `#context [${body}]`
					: pageLabelSource(`[${body}]`, this.dynamicWidth ? undefined : width);
		}
		if (
			!this.measurementOnly &&
			mode !== 'measure' &&
			s.linkFactory &&
			s.href
		) {
			const id = s.href.slice(1);
			// Built-in contents numbers can stay in Typst without a JS callback pass.
			const index =
				s.linkFactory === pageLabel
					? undefined
					: this.renderer.registerLink?.(s.linkFactory, id, this);
			const sample = quoted(this.text);
			const sideways = s.writingMode === 'sideways-lr';
			const limit = sideways
				? (this.fixedHeight >= 0
						? this.fixedHeight
						: this.renderer.contentHeight) - this.totalInsetY
				: s.width === 'fit-content'
					? Math.min(this.maxWidth, this.availableWidth) - this.totalInsetX
					: this.innerWidth;
			const label =
				index === undefined
					? 'str(dest.location().page())'
					: `pdf-lib-labels.at(${index}, default: none)`;
			literal = `#context {
				let dest = ${firstTarget(id)}
				${index === undefined ? '' : `if dest != none and pdf-lib-labels.len() == 0 { [#metadata((${index}, dest.location().page(), counter(page).final().first())) <pdf-lib-link>] }`}
				let value = if dest != none { ${label} }
				if value == none { ${sample} } else {
					if measure(value).width > ${limit + 0.01}pt { panic("${sideways ? referenceVerticalOverflow : referenceOverflow}") }
					value
				}
			}`;
		}
		if (this.#limited && !s.pageParts && !s.linkFactory) {
			const cap =
				s.writingMode === 'sideways-lr'
					? this.fixedHeight >= 0
						? this.fixedHeight - this.totalInsetY
						: this.renderer.contentHeight
					: s.width === 'fit-content'
						? Math.min(this.maxWidth, this.availableWidth) - this.totalInsetX
						: this.innerWidth;
			const marker =
				s.textOverflow === 'ellipsis'
					? '"…"'
					: s.textOverflow === 'clip'
						? '""'
						: 'none';
			const available = this.limitsHeight
				? `${this.fixedHeight - this.totalInsetY}pt`
				: 'none';
			const wordsFit = s.whiteSpace !== 'nowrap' && this.wordsFit(lines, cap);
			if (!wordsFit || s.lineClamp || this.limitsHeight)
				literal = `#pdf-lib-limit(${quoted(lines.join('\n'))}, ${s.lineClamp ?? 'none'}, ${s.whiteSpace === 'nowrap'}, ${marker}, ${this.lineAdvance}pt, ${cap}pt, ${available}, ${this.#limitHint(cap)}, ${wordsFit})`;
		}
		if (s.letterSpacing)
			literal = `#text(tracking: ${s.letterSpacing}pt)[${literal}]`;
		const text = this.anchor + literal;
		if (
			this.fontBox !== undefined &&
			s.textAlign === 'left' &&
			this.minHeightAlign === 'top'
		) {
			const leading = this.leading;
			const factor = s.lineHeight ?? this.renderer.lineHeight;
			// Grids set normal edges for plain cells, even when Text defaults to trim.
			const args =
				factor === this.renderer.lineHeight && s.textBoxTrim === 'none'
					? ''
					: `, ${bundledEdges(factor, s)}`;
			const fill =
				s.color === '#000000'
					? ''
					: `, fill: ${typstColor(s.color) ?? 'black'}`;
			const weight = s.fontWeight === 'bold' ? ', weight: "bold"' : '';
			const style = s.fontStyle === 'italic' ? ', style: "italic"' : '';
			const body = `#text(size: ${this.#fontSize}pt${args}${fill}${weight}${style})[${text}]`;
			if (mode === 'inline')
				return leading && this.intrinsicSize?.width !== this.width
					? `#set par(leading: ${leading}pt)\n${body}`
					: body;
			return `#par(spacing: 0pt, leading: ${leading}pt)[${body}]`;
		}
		const font = this.renderer.fontFamily(s.fontFamily, s, this.warnings);
		const align =
			s.textAlign === 'right'
				? 'right'
				: s.textAlign === 'center'
					? 'center'
					: 'left';
		const expression = this.renderer.fontExpression(font);
		const family =
			!this.renderer.useBundledFonts || font === bundledFontFamily
				? expression
				: `(${expression}, ${quoted(bundledFontFamily)})`;
		const factor =
			s.lineHeight === undefined ? '' : `, factor: ${s.lineHeight}`;
		const bundled = this.renderer.isBundledFont(font);
		const macro = bundled ? 'pdf-lib-text' : 'pdf-lib-custom-text';
		const paragraph = (body: string) => {
			const edges = textEdges(s);
			// Restore the trimmed height between lines, never outside the paragraph.
			if (edges && bundled) {
				body = `#set par(leading: ${this.leading}pt)\n#set text(${bundledEdges(s.lineHeight ?? this.renderer.lineHeight, s)})\n${body}`;
			} else if (edges) {
				const edgeArgs = [
					edges.top && `top-edge: "${edges.top}"`,
					edges.bottom && `bottom-edge: "${edges.bottom}"`,
				]
					.filter(Boolean)
					.join(', ');
				body = `#context {
				let advance = text.size * ${s.lineHeight ?? this.renderer.lineHeight}
				set par(leading: advance - measure(text(${edgeArgs}, "H")).height)
				set text(${edgeArgs})
				[${body}]
			}`;
			}
			const source = `#${macro}(${family}, ${this.renderer.length(this.#fontSize)}, ${typstColor(s.color) ?? 'black'}, ${s.fontWeight === 'bold' ? '"bold"' : '"regular"'}, ${s.fontStyle === 'italic' ? '"italic"' : '"normal"'}, ${s.textAlign === 'justify'}${factor})[${body}]`;
			return s.lang ? `#text(${typstLanguage(s.lang)})[${source}]` : source;
		};
		if (mode === 'measure') return paragraph(literal);
		if (s.writingMode !== 'sideways-lr') {
			const cross = this.minHeightAlign;
			// Stack labels need explicit PDF paragraph tags inside the line-height scope.
			const body = mode === 'paragraph' ? `#par[${text}]` : text;
			return paragraph(
				`#align(${align}${cross === 'top' ? '' : ` + ${cross}`})[${body}]`,
			);
		}
		const cross =
			s.alignContent === 'start'
				? 'left'
				: s.alignContent === 'end'
					? 'right'
					: 'center';
		// Align the lines in reading coordinates, independently of the rotated block.
		return paragraph(
			`#align(${cross} + ${this.minHeightAlign})[#rotate(-90deg, reflow: true)[#align(${align} + top)[${text}]]]`,
		);
	}
}

export class Image extends Node {
	declare settings: Resolved<ImageSettings, 'width' | 'height'>;
	readonly source: string;
	protected imageHeight: number;
	#imageWidth?: number;

	constructor(source: string, settings: ImageSettings = {}) {
		const { width, height, box } = imageSettings(settings);
		super(box);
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
	async dimensions(): Promise<{ width: number; height: number }> {
		return this.settings.info ?? this.renderer.getImageDimensions(this.source);
	}
	async prepareForRender() {
		const s = this.settings;
		const { width, height } = await fitImageSize(
			s.width === 'auto'
				? 'auto'
				: relativePoints(s.width, this.availableWidth),
			s.height,
			this.maxWidth,
			s.maxHeight ?? Infinity,
			() => this.dimensions(),
			{ width: this.totalInsetX, height: this.totalInsetY },
			s,
		);
		if (!this.measurementOnly && s.width !== 'auto' && s.height !== 'auto')
			await this.renderer.preloadImage(this.source);
		this.#imageWidth = width;
		this.imageHeight = height;
	}
	protected async content(
		_bounded = false,
		allocation?: string,
	): Promise<string> {
		const r = this.renderer;
		const width = this.innerWidth;
		const height = this.height - this.totalInsetY;
		if (this.measurementOnly)
			return `#box(width: ${r.length(width)}, height: ${r.length(height)})`;
		const { objectFit, objectPosition, maxHeight, alt } = this.settings;
		if (this.dynamicWidth && r.remote) {
			const natural =
				this.settings.height === 'auto' || (objectFit && objectFit !== 'fill')
					? await this.dimensions()
					: undefined;
			return r.remote.imageSource(
				this,
				this.source,
				natural,
				height,
				allocation,
			);
		}
		// Grid and vertical flex determine the viewport height inside Typst.
		if (allocation && objectFit) {
			const { px, py } = positionFractions(objectPosition);
			const limit =
				maxHeight === undefined
					? allocation
					: `calc.min(${allocation}, ${maxHeight}pt)`;
			const viewport = `if ${allocation} == auto { ${height}pt } else { ${limit} - ${this.totalInsetY}pt }`;
			if (objectFit === 'fill')
				return r.image(this.source, r.length(width), viewport, 'stretch', alt);
			const natural = await this.dimensions();
			const ratio = natural.width / natural.height;
			const fitHeight = {
				contain: `calc.min(h, ${width / ratio}pt)`,
				cover: `calc.max(h, ${width / ratio}pt)`,
				none: `${natural.height}pt`,
				'scale-down': `calc.min(h, ${Math.min(natural.height, width / ratio)}pt)`,
			}[objectFit];
			const image = await r.image(this.source, 'iw', 'ih', 'stretch', alt);
			return `#{let h = ${viewport}; let ih = ${fitHeight}; let iw = ih * ${ratio}; block(width: ${width}pt, height: h, clip: true)[#place(top + left, dx: (${width}pt - iw) * ${px}, dy: (h - ih) * ${py})[${image}]]}`;
		}
		const art = await imagePlacement(this.settings, width, height, () =>
			this.dimensions(),
		);
		const image = await r.image(
			this.source,
			r.length(art.width),
			r.length(art.height),
			this instanceof Svg && !this.settings.objectFit ? 'contain' : 'stretch',
			this.settings.alt,
		);
		if (art.width === width && art.height === height) return image;
		return `#block(width: ${r.length(width)}, height: ${r.length(height)}, clip: ${art.clip})[#place(top + left, dx: ${r.length(art.x)}, dy: ${r.length(art.y)})[${image}]]`;
	}
}

/** SVG is embedded natively; no browser DOM or jsPDF dependency is required. */
export class Svg extends Image {
	constructor(source: string, settings: SvgSettings = {}) {
		super(svgSource(source), settings);
		if (settings.objectPosition) this.settings.objectFit ??= 'contain';
	}
	async dimensions() {
		return this.renderer.getSvgDimensions(this.source);
	}
}

export class RichTextFlow extends Node {
	declare settings: Resolved<ReturnType<typeof richTextSettings>>;
	/** @internal */
	readonly blocks: ReturnType<typeof parseDeltaBlocks>;
	readonly #images = new Map<
		Extract<ReturnType<typeof parseDeltaBlocks>[number], { type: 'image' }>,
		Image
	>();
	constructor(
		blocks: ReturnType<typeof parseDeltaBlocks>,
		settings: DeltaSettings = {},
	) {
		super(richTextSettings(settings));
		this.blocks = blocks;
		for (const block of blocks) {
			if (block.type !== 'image') continue;
			const a = block.attributes;
			this.#images.set(
				block,
				new Image(block.source, {
					width: deltaDimension(a.width) ?? 'auto',
					height: deltaDimension(a.height) ?? 'auto',
					maxHeight: settings.image?.maxHeight,
					href: a.link,
					alt: a.alt,
				}),
			);
		}
	}
	protected onAttach(renderer: Renderer) {
		this.settings.fontSize ??= renderer.fontSize;
	}
	get #fontSize() {
		return this.settings.fontSize ?? this.renderer.fontSize;
	}
	get layoutChildren(): readonly Node[] {
		return [...this.#images.values()];
	}
	async prepareForRender() {
		const image: DeltaSettings['image'] = this.settings.image;
		await Promise.all(
			this.layoutChildren.map((node) => {
				node.dynamicWidth = this.dynamicWidth;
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
	private marginsAt(index: number) {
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
			return headingStyle(level, this.#fontSize, {
				...this.renderer.headings?.[level],
				...this.settings.headings?.[level],
			});
		return this.settings.paragraph;
	}
	get #blankHeight() {
		return (
			this.#fontSize * (this.settings.lineHeight ?? this.renderer.lineHeight)
		);
	}
	// Typst discards weak gaps at a container boundary; carry them in the outer flow instead.
	get flowMarginTop(): number {
		const first = this.blocks.findIndex(
			(block) => block.type === 'image' || block.segments.length,
		);
		const blanks = first < 0 ? this.blocks.length : first;
		return Math.max(
			super.flowMarginTop,
			blanks * this.#blankHeight +
				(first < 0 ? 0 : points(this.marginsAt(first)?.marginTop ?? 0)),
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
					(this.blocks.length - 1 - i) * this.#blankHeight +
					points(this.marginsAt(i)?.marginBottom ?? 0)
				);
			}
		}
		return super.flowMarginBottom;
	}
	protected async content(): Promise<string> {
		const s = this.settings;
		const r = this.renderer;
		const listStyle = (
			gap: ListStyle['gap'],
			defaults?: ListStyle,
			overrides?: ListStyle,
		): ListStyle => ({
			paddingLeft: overrides?.paddingLeft ?? defaults?.paddingLeft,
			gap: gap ?? overrides?.gap ?? defaults?.gap,
		});
		const sublist = (
			node: OrderedList | UnorderedList,
			parent: ListSettings,
		): string => {
			if (!node.blocks.length) return '';
			const settings = nestedListSettings(parent, node.settings);
			const ordered = node.blocks[0].attributes.list === 'ordered';
			const key = ordered ? 'orderedList' : 'unorderedList';
			const paddingLeft = settings.paddingLeft ?? r[key]?.paddingLeft;
			const gap = settings.gap ?? r[key]?.gap;
			const { runs, wrap } = paragraphStyle(
				{
					...settings,
					...r.paragraphFont(settings.fontFamily),
					lineHeight: settings.lineHeight ?? r.lineHeight,
					autoLinkBehavior: settings.autoLinkBehavior ?? r.autoLinkBehavior,
				},
				(face) => r.fontFamily(settings.fontFamily, face, this.warnings),
			);
			const items = node.blocks.map((block) => {
				const children =
					block.sublists?.map(({ list }) => sublist(list, settings)).join('') ??
					'';
				return `[#pdf-lib-wrap[${runs(block).body || '#text("")'}]${children}]`;
			});
			const indent =
				paddingLeft ?? Math.max(0, 18 - points(parent.fontSize ?? r.fontSize));
			return `#[${wrap(`#${ordered ? 'enum' : 'list'}(indent: ${points(indent)}pt, spacing: ${points(gap ?? 0)}pt, ${items.join(',')})`)}]`;
		};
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
				...r.paragraphFont(s.fontFamily),
				fallbackFont: s.fallbackFont && r.fontFamily(s.fallbackFont),
				fontSize: s.fontSize,
				lang: s.lang,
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
				lineHeight: s.lineHeight ?? r.lineHeight,
				paragraph: s.paragraph,
				orderedList: listStyle(s.gap, r.orderedList, s.orderedList),
				unorderedList: listStyle(s.gap, r.unorderedList, s.unorderedList),
				textDecorationThickness: s.textDecorationThickness,
			},
			(block) => {
				const asset = assets.get(block);
				if (asset === undefined) throw new Error('Missing Delta image');
				return asset;
			},
			true,
			(face) => r.fontFamily(s.fontFamily, face, this.warnings),
			(child) => sublist(child, s),
			this.dynamicWidth ? undefined : this.innerWidth,
		);
	}
}
