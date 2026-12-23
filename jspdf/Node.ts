import type { jsPDF } from '@moritzloewenstein/jspdf';
import { normalizeBackground } from '../shared/background.ts';
import {
	borderArcs,
	borderRadii,
	type resolveBorders,
	roundedBorder,
} from '../shared/borders.ts';
import { LayoutNode } from '../shared/layout-node.ts';
import { fixedMargin } from '../shared/margins.ts';
import type { BackgroundSettings } from '../shared/types.ts';
import { convertColor, parseLink } from '../shared/util.ts';
import { addLink } from './Navigation.ts';
import type { Renderer } from './Renderer.ts';

export function setOpacity(doc: jsPDF, opacity: number) {
	doc.setGState(new doc.GState({ opacity, 'stroke-opacity': opacity }));
}

function traceArcs(
	doc: jsPDF,
	arcs: ReturnType<typeof roundedBorder>['outer'][number],
	move = true,
) {
	for (const { points, curved } of arcs) {
		const [[x0, y0], [x1, y1], [x2, y2], [x3, y3]] = points;
		if (move) doc.moveTo(x0, y0);
		else doc.lineTo(x0, y0);
		if (curved) doc.curveTo(x1, y1, x2, y2, x3, y3);
		move = false;
	}
}

function traceOuter(doc: jsPDF, rounded: ReturnType<typeof roundedBorder>) {
	for (const [i, side] of rounded.outer.entries())
		traceArcs(doc, side, i === 0);
	doc.close();
}

// Cell boxes share paint settings, but each track supplies its own geometry.
export function backgroundPaint(
	renderer: Renderer,
	settings: BackgroundSettings,
	borders?: Node['borders'],
) {
	const { backgroundImage, backgroundColor } = settings;
	const color = backgroundColor != null && convertColor(backgroundColor);
	const image = backgroundImage && normalizeBackground(settings);
	return (
		x: number,
		y: number,
		width: number,
		height: number,
		rounded?: ReturnType<typeof roundedBorder>,
	) => {
		const { doc } = renderer;
		if (color) {
			doc.setFillColor(color[0], color[1], color[2]);
			if (color[3] !== undefined) setOpacity(doc, color[3]);
			if (rounded) {
				traceOuter(doc, rounded);
				doc.fill();
			} else doc.rect(x, y, width, height, 'F');
			if (color[3] !== undefined) setOpacity(doc, 1);
		}
		if (!image) return;
		doc.saveGraphicsState();
		if (rounded) traceOuter(doc, rounded);
		else doc.rect(x, y, width, height, null);
		doc.clip().discardPath();
		return renderer
			.renderBackground(backgroundImage, image, x, y, width, height, borders)
			.finally(() => doc.restoreGraphicsState());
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
		const radii = borderRadii(this.settings);
		const edges = Object.values(this.borders);
		const rounded =
			width > 0 && renderingHeight > 0 && radii.some((radius) => radius > 0)
				? roundedBorder(width, renderingHeight, radii, borderArcs(edges), x, y)
				: undefined;
		if (
			this.settings.backgroundColor != null ||
			this.settings.backgroundImage != null
		) {
			const paint = backgroundPaint(this.renderer, this.settings, this.borders);
			const pending = paint(x, y, width, renderingHeight, rounded);
			if (pending) await pending;
		}
		this.#renderBorder(x, y, width, renderingHeight, edges, rounded);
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
		edges: ReturnType<typeof resolveBorders>['top'][],
		rounded?: ReturnType<typeof roundedBorder>,
	) {
		if (!edges.some(Boolean)) return;
		const { doc } = this.renderer;
		const [t, r, b, l] = edges.map((edge) => edge?.width ?? 0);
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
		doc.saveGraphicsState();
		for (const [i, edge] of edges.entries()) {
			if (!edge) continue;
			const next = (i + 1) % edges.length;
			doc.setFillColor(...edge.color);
			setOpacity(doc, edge.opacity);
			if (rounded) {
				traceArcs(doc, rounded.outer[i]);
				traceArcs(doc, rounded.inner[i], false);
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
