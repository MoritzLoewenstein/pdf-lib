import type { GState, jsPDF } from 'jspdf';
import {
	borderJoinAngles,
	borderRadii,
	boxInsets,
	resolveBorders,
	roundedSideArcs,
} from '../shared/borders.ts';
import { LayoutNode } from '../shared/layout-node.ts';
import { fixedMargin } from '../shared/margins.ts';
import { convertColor, parseLink } from '../shared/util.ts';
import { addLink } from './Navigation.ts';
import type { Renderer } from './Renderer.ts';

export function setOpacity(doc: jsPDF, opacity: number) {
	// jsPDF exposes the constructor on the instance but declares it as a method.
	const GraphicsState = doc.GState as unknown as typeof GState;
	doc.setGState(new GraphicsState({ opacity, 'stroke-opacity': opacity }));
}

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
export class Node extends LayoutNode<Renderer, Node> {
	/** @internal Continue a generated layout fragment on a new page. */
	endsPage = false;
	#renderedAtHeight: number | null = null;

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

	get height(): number {
		return Math.max(this.minHeight, this.totalInsetY);
	}

	get renderedAtHeight(): number | null {
		return this.#renderedAtHeight;
	}

	/** External spacing in PDF units used by the page flow. */
	get flowMarginTop(): number {
		return 0;
	}
	get flowMarginBottom(): number {
		return this.settings.marginBottom;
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
			!this.settings.flexGrow &&
			!this.settings.flexBasis &&
			this.settings.alignSelf !== 'stretch' &&
			this.flowHeight === 0
		);
	}
	/** Gap before this node in the current vertical flow. */
	gapAfter(previous?: Node): number {
		return previous
			? Math.max(
					previous.flowMarginBottom,
					this.flowMarginTop,
					fixedMargin(this.settings.marginTop),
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
		return this.height + this.settings.marginBottom;
	}

	get innerWidth(): number {
		return this.width - this.totalInsetX;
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

	get breakAfter() {
		return this.settings.breakAfter ?? 'auto';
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
		const width = this.width;
		const requested = borderRadii(this.settings);
		const [tl, tr, br, bl] = requested;
		const scale = Math.min(
			1,
			Math.max(0, width) / (Math.max(tl + tr, bl + br) || 1),
			Math.max(0, renderingHeight) / (Math.max(tl + bl, tr + br) || 1),
		);
		const radii = requested.map((radius) => radius * scale);
		const edges = Object.values(resolveBorders(this.settings));
		const widths = edges.map((edge) => edge?.width ?? 0);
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
		if (this.settings.backgroundColor != null) {
			const color = convertColor(this.settings.backgroundColor);
			this.renderer.doc.setFillColor(color[0], color[1], color[2]);
			if (color[3] !== undefined) setOpacity(doc, color[3]);
			if (roundedOuter) {
				for (let side = 0; side < 4; side++)
					roundedOuter(side, false, side === 0);
				doc.close().fill();
			} else doc.rect(x, y, width, renderingHeight, 'F');
			if (color[3] !== undefined) setOpacity(doc, 1);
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
		if (this.settings.id)
			this.renderer.navigation.mark(doc, this.settings.id, y);
		const href = parseLink(this.settings.href);
		if (href) addLink(this.renderer, href, x, y, width, renderingHeight);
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
		doc.saveGraphicsState();
		for (const [i, edge] of edges.entries()) {
			if (!edge) continue;
			const next = (i + 1) % edges.length;
			doc.setFillColor(...edge.color);
			setOpacity(doc, edge.opacity);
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
