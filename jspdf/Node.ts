import type { GState, jsPDF } from 'jspdf';
import {
	borderJoinAngles,
	borderRadii,
	boxInsets,
	resolveBorders,
	roundedSideArcs,
} from '../shared/borders.ts';
import {
	nodeLengthKeys,
	type PointSettings,
	pointSettings,
} from '../shared/length.ts';
import { validateMargins } from '../shared/margins.ts';
import type { NodeSettings } from '../shared/types.ts';
import { convertColor, parseLink } from '../shared/util.ts';
import type { Renderer } from './Renderer.ts';

// Trace the inner side backwards to fill the band between the two curves.
function roundedSides(
	doc: jsPDF,
	x: number,
	y: number,
	width: number,
	height: number,
	radii: readonly number[],
	joins: readonly number[],
	[t, r, b, l]: readonly number[],
) {
	const w = Math.max(0, width - l - r);
	const h = Math.max(0, height - t - b);
	const rx = radii.map((radius, i) =>
		Math.max(0, radius - (i === 1 || i === 2 ? r : l)),
	);
	const ry = radii.map((radius, i) => Math.max(0, radius - (i >= 2 ? b : t)));
	const maxX = Math.max(rx[0] + rx[1], rx[2] + rx[3]);
	const maxY = Math.max(ry[0] + ry[3], ry[1] + ry[2]);
	const sx = maxX > w ? w / maxX : 1;
	const sy = maxY > h ? h / maxY : 1;
	return (side: number, reverse = false, move = true) => {
		const arcs = roundedSideArcs(side, joins);
		if (reverse) arcs.reverse();
		for (const { corner, points } of arcs) {
			if (reverse) points.reverse();
			const right = corner === 1 || corner === 2;
			const bottom = corner >= 2;
			const a = rx[corner] * sx;
			const b = ry[corner] * sy;
			const cx = x + l + (right ? w - a : a);
			const cy = y + t + (bottom ? h - b : b);
			const [[x0, y0], [x1, y1], [x2, y2], [x3, y3]] = points.map(
				([px, py]) => [cx + a * px, cy + b * py],
			);
			if (move && !reverse) doc.moveTo(x0, y0);
			else doc.lineTo(x0, y0);
			if (a || b) doc.curveTo(x1, y1, x2, y2, x3, y3);
			move = false;
		}
	};
}

/**
 * @class Node
 * @description Base class for all nodes.
 */
export class Node {
	fixedHeight = -1;
	/** @internal Continue a generated layout fragment on a new page. */
	endsPage = false;
	#parent: Node | null = null;
	#renderedAtHeight: number | null = null;
	#minHeight: number;
	settings: PointSettings<NodeSettings, (typeof nodeLengthKeys)[number]>;
	renderer: Renderer;

	constructor(renderer: Renderer, input: NodeSettings = {}) {
		const settings = pointSettings(input, ...nodeLengthKeys);
		validateMargins(settings.marginTop, settings.marginBottom);
		this.settings = settings;
		this.settings.width = settings.width ?? 100;
		this.settings.marginBottom = settings.marginBottom || 0;
		this.settings.paddingLeft = settings.paddingLeft ?? settings.padding ?? 0;
		this.settings.paddingRight = settings.paddingRight ?? settings.padding ?? 0;
		this.settings.paddingTop = settings.paddingTop ?? settings.padding ?? 0;
		this.settings.paddingBottom =
			settings.paddingBottom ?? settings.padding ?? 0;
		this.settings.fillLastPage = settings.fillLastPage || false;
		this.settings.backgroundColor = settings.backgroundColor || null;
		this.settings.link = settings.link || null;
		this.fixedHeight =
			settings.height === undefined ? -1 : renderer.toPDFUnit(settings.height);
		this.#minHeight = renderer.toPDFUnit(settings.minHeight ?? 0);
		this.settings.fullHeight = settings.fullHeight || false;
		this.settings.dontBreakAfter = settings.dontBreakAfter || false;
		this.settings.floatBottom = settings.floatBottom || false;

		this.renderer = renderer;
	}

	set fullHeight(fullHeight) {
		this.settings.fullHeight = fullHeight;
	}

	get floatBottom() {
		return this.settings.floatBottom ?? false;
	}

	/**
	 * @description Set the parent of the node.
	 * @param {Node} parent the parent node
	 * @returns {Node} The own node instance
	 */
	setParent(parent: Node): this {
		this.#parent = parent;
		return this;
	}

	get parent(): Node | null {
		return this.#parent;
	}

	/** @internal Direct children in the authored layout tree. */
	get layoutChildren(): readonly Node[] {
		return [];
	}

	protected get insets() {
		return boxInsets(this.settings);
	}

	protected get totalInsetX(): number {
		const { left, right } = this.insets;
		return left + right;
	}

	get totalInsetY(): number {
		const { top, bottom } = this.insets;
		return top + bottom;
	}

	get minHeight(): number {
		if (this.settings.fullHeight) {
			return Math.max(this.#minHeight, this.#parent?.renderedAtHeight ?? 0);
		}
		return this.#minHeight;
	}

	set minHeight(value: number) {
		this.#minHeight = value;
	}

	get height(): number {
		return Math.max(this.minHeight, this.renderer.toPDFUnit(this.totalInsetY));
	}

	get renderedAtHeight(): number | null {
		return this.#renderedAtHeight;
	}

	/** External spacing in PDF units used by the page flow. */
	get flowMarginTop(): number {
		return 0;
	}
	get flowMarginBottom(): number {
		return this.renderer.toPDFUnit(this.settings.marginBottom);
	}
	/** Height of the box, without margins. */
	get flowHeight(): number {
		return this.fixedHeight >= 0
			? this.fixedHeight
			: Math.max(
					this.minHeight,
					this.totalHeight - this.flowMarginTop - this.flowMarginBottom,
				);
	}
	get emptyFlowBox(): boolean {
		return (
			!this.settings.fillLastPage &&
			!this.settings.fullHeight &&
			this.flowHeight === 0
		);
	}
	/** Gap before this node in the current vertical flow. */
	gapAfter(previous?: Node): number {
		return previous
			? Math.max(
					previous.flowMarginBottom,
					this.flowMarginTop,
					this.renderer.toPDFUnit(this.settings.marginTop ?? 0),
				)
			: 0;
	}
	/** Existing node painters take their own leading spacing into account. */
	flowOffset(previous?: Node): number {
		return previous ? this.gapAfter(previous) - this.flowMarginTop : 0;
	}
	protected heightForRender(_atPageStart: boolean): number {
		return this.height;
	}

	get totalHeight(): number {
		if (this.settings.fullHeight) {
			return (
				(this.#parent?.renderedAtHeight ?? 0) +
				this.renderer.toPDFUnit(this.settings.marginBottom)
			);
		}
		return this.height + this.renderer.toPDFUnit(this.settings.marginBottom);
	}

	get innerWidth(): number {
		return this.width - this.totalInsetX;
	}

	get maxWidth(): number {
		return this.settings.maxWidth ?? this.renderer.contentWidth;
	}

	get width(): number {
		return typeof this.settings.width === 'number'
			? Math.min(this.settings.width, this.maxWidth)
			: 0;
	}

	get isSplittable(): boolean {
		return false;
	}

	get splittable(): boolean {
		return false;
	}

	split(_startingY: number, _extraMargin = 0, _atPageStart = false): Node[] {
		return [this];
	}

	get dontBreakAfter(): boolean {
		return this.settings.dontBreakAfter ?? false;
	}

	/**
	 * @description Hook for nodes that need async precomputation before pagination/rendering.
	 */
	async prepareForRender(): Promise<void> {
		// no-op by default
	}

	/**
	 *
	 * @param {Number} x x offset of the rendering
	 * @param {Number} y y offset of the rendering
	 * @param {Boolean} lastElementOfDocument is this the last element of the document
	 * @async
	 */
	async render(
		x: number,
		y: number,
		lastElementOfDocument = false,
		atPageStart = false,
	): Promise<void> {
		let renderingHeight =
			this.fixedHeight === -1
				? this.heightForRender(atPageStart)
				: this.fixedHeight;
		if (this.settings.fillLastPage && lastElementOfDocument) {
			renderingHeight =
				this.renderer.doc.internal.pageSize.height -
				y -
				this.renderer.bodyBottomSpace;
		}
		this.#renderedAtHeight = renderingHeight;
		const { doc } = this.renderer;
		const width = this.renderer.toPDFUnit(this.width);
		const requested = borderRadii(this.settings).map((radius) =>
			this.renderer.toPDFUnit(radius),
		);
		const [tl, tr, br, bl] = requested;
		const scale = Math.min(
			1,
			Math.max(0, width) / (Math.max(tl + tr, bl + br) || 1),
			Math.max(0, renderingHeight) / (Math.max(tl + bl, tr + br) || 1),
		);
		const radii = requested.map((radius) => radius * scale);
		const edges = Object.values(resolveBorders(this.settings));
		const widths = edges.map((edge) =>
			this.renderer.toPDFUnit(edge?.width ?? 0),
		);
		const joins = borderJoinAngles(widths);
		const roundedOuter = radii.some((radius) => radius > 0)
			? roundedSides(
					doc,
					x,
					y,
					width,
					renderingHeight,
					radii,
					joins,
					[0, 0, 0, 0],
				)
			: undefined;
		if (this.settings.backgroundColor !== null) {
			// The instance exposes a constructor, but jsPDF declares it as a method.
			const GraphicsState = this.renderer.doc
				.GState as unknown as typeof GState;
			const color = convertColor(this.settings.backgroundColor);
			this.renderer.doc.setFillColor(color[0], color[1], color[2]);
			if (color[3] !== undefined)
				this.renderer.doc.setGState(
					new GraphicsState({
						opacity: Math.min(color[3], 1),
					}),
				);
			if (roundedOuter) {
				for (let side = 0; side < 4; side++)
					roundedOuter(side, false, side === 0);
				doc.close().fill();
			} else doc.rect(x, y, width, renderingHeight, 'F');
			this.renderer.doc.setGState(new GraphicsState({ opacity: 1 }));
		}
		this.#renderBorder(
			x,
			y,
			width,
			renderingHeight,
			radii,
			edges,
			widths,
			joins,
			roundedOuter,
		);
		const link = parseLink(this.settings.link);
		if (link) {
			this.renderer.doc.link(
				x,
				y,
				this.renderer.toPDFUnit(this.width),
				renderingHeight,
				{
					url: link,
				},
			);
		}
	}

	#renderBorder(
		x: number,
		y: number,
		width: number,
		height: number,
		radii: readonly number[],
		edges: ReturnType<typeof resolveBorders>['top'][],
		widths: readonly number[],
		joins: readonly number[],
		roundedOuter?: ReturnType<typeof roundedSides>,
	) {
		if (!edges.some(Boolean)) return;
		const { doc } = this.renderer;
		const [t, r, b, l] = widths;
		const outer = [
			[x, y],
			[x + width, y],
			[x + width, y + height],
			[x, y + height],
		];
		const inner = [
			[x + l, y + t],
			[x + width - r, y + t],
			[x + width - r, y + height - b],
			[x + l, y + height - b],
		];
		const roundedInner = roundedOuter
			? roundedSides(doc, x, y, width, height, radii, joins, widths)
			: undefined;
		const GraphicsState = doc.GState as unknown as typeof GState;
		doc.saveGraphicsState();
		for (const [i, edge] of edges.entries()) {
			if (!edge) continue;
			const next = (i + 1) % edges.length;
			doc.setFillColor(...edge.color);
			doc.setGState(new GraphicsState({ opacity: edge.opacity }));
			if (roundedOuter && roundedInner) {
				roundedOuter(i);
				roundedInner(i, true);
			} else {
				doc.moveTo(outer[i][0], outer[i][1]);
				for (const [px, py] of [outer[next], inner[next], inner[i]])
					doc.lineTo(px, py);
			}
			doc.close().fill();
		}
		doc.restoreGraphicsState();
	}
}
