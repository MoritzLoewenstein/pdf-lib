import type { GState } from 'jspdf';
import { validateMargins } from '../shared/margins.ts';
import type { NodeSettings } from '../shared/types.ts';
import { convertColor, parseLink } from '../shared/util.ts';
import type { Renderer } from './Renderer.ts';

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
	settings: NodeSettings;
	renderer: Renderer;

	constructor(renderer: Renderer, settings: NodeSettings = {}) {
		validateMargins(settings.marginTop, settings.marginBottom);
		this.settings = settings;
		this.settings.width = settings.width ?? 100;
		this.settings.marginBottom = settings.marginBottom || 0;
		this.settings.paddingLeft = settings.paddingLeft ?? 0;
		this.settings.paddingRight = settings.paddingRight ?? 0;
		this.settings.paddingTop = settings.paddingTop ?? 0;
		this.settings.paddingBottom = settings.paddingBottom ?? 0;
		this.settings.borderWidth = settings.borderWidth ?? 0;
		this.settings.borderColor = settings.borderColor ?? [0, 0, 0];
		this.settings.borderSides = settings.borderSides || [
			'top',
			'right',
			'bottom',
			'left',
		];
		this.settings.fillLastPage = settings.fillLastPage || false;
		this.settings.backgroundColor = settings.backgroundColor || null;
		this.settings.link = settings.link || null;
		this.fixedHeight =
			settings.height === undefined ? -1 : renderer.toPDFUnit(settings.height);
		this.#minHeight = settings.minHeight ?? 0;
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

	protected get totalPaddingX(): number {
		return this.settings.paddingLeft + this.settings.paddingRight;
	}

	get totalPaddingY(): number {
		return this.settings.paddingTop + this.settings.paddingBottom;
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
		return Math.max(
			this.minHeight,
			this.renderer.toPDFUnit(this.totalPaddingY),
		);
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
		return this.width - this.totalPaddingX;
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
			this.renderer.doc.rect(
				x,
				y,
				this.renderer.toPDFUnit(this.width),
				renderingHeight,
				'F',
			);
			this.renderer.doc.setGState(new GraphicsState({ opacity: 1 }));
		}
		if (this.settings.borderWidth > 0) {
			this.renderer.doc.setLineWidth(
				this.renderer.toPDFUnit(this.settings.borderWidth),
			);
			const color = convertColor(this.settings.borderColor);
			this.renderer.doc.setDrawColor(color[0], color[1], color[2]);
			if (
				this.settings.borderSides.includes('top') &&
				this.settings.borderSides.includes('right') &&
				this.settings.borderSides.includes('bottom') &&
				this.settings.borderSides.includes('left')
			) {
				this.renderer.doc.rect(
					x,
					y,
					this.renderer.toPDFUnit(this.width),
					renderingHeight,
				);
				this.renderer.doc.stroke();
			} else {
				if (this.settings.borderSides.includes('top')) {
					this.renderer.doc.line(
						x,
						y,
						x + this.renderer.toPDFUnit(this.width),
						y,
					);
				}
				if (this.settings.borderSides.includes('right')) {
					this.renderer.doc.line(
						x + this.renderer.toPDFUnit(this.width),
						y,
						x + this.renderer.toPDFUnit(this.width),
						y + renderingHeight,
					);
				}
				if (this.settings.borderSides.includes('bottom')) {
					this.renderer.doc.line(
						x,
						y + renderingHeight,
						x + this.renderer.toPDFUnit(this.width),
						y + renderingHeight,
					);
				}
				if (this.settings.borderSides.includes('left')) {
					this.renderer.doc.line(x, y, x, y + renderingHeight);
				}
			}
		}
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
}
