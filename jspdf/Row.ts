import type { RowSettings } from '../shared/types.ts';
import { layoutRow } from '../yoga/layout.ts';
import { Node } from './Node.ts';
import type { Renderer } from './Renderer.ts';

export type { RowSettings } from '../shared/types.ts';

/**
 * @class Row
 * @description Row node for rendering multiple nodes in a row.
 */
export class Row extends Node {
	nodes: Node[] = [];
	wraps: Row[] = [];

	constructor(renderer: Renderer, settings: RowSettings = {}) {
		super(renderer, settings);
		this.settings.justify = settings.justify ?? 'space-between'; //options: space-between, flex-start
		this.settings.columnGap = settings.columnGap ?? 0;
		this.settings.wrap = settings.wrap ?? false;
		this.settings.fillHeight = settings.fillHeight ?? true;
	}

	/**
	 * @description Add a node to the row
	 * @param {Node} node the node to add to the row
	 * @returns {Row} The row instance
	 */
	addNode(node: Node, dontWrap = false): this {
		this.nodes.push(node);
		node.setParent(this);
		if (!dontWrap) this.wrap();
		return this;
	}

	/**
	 * @description Add multiple nodes to the row
	 * @param {Node} nodes the nodes to add to the row
	 * @returns {Row} The row instance
	 */
	addNodes(nodes: Node[] = [], dontWrap = false): this {
		if (nodes.length === 0) return this;
		this.nodes.push(...nodes);
		nodes.forEach((node) => {
			node.setParent(this);
		});
		if (!dontWrap) this.wrap();
		return this;
	}

	async prepareForRender(): Promise<void> {
		await Promise.all(this.nodes.map((node) => node.prepareForRender()));
		this.wrap();
	}

	get height(): number {
		if (this.wraps.length > 0) {
			return Math.max(
				this.wraps.reduce((prev, wrap) => prev + wrap.height, 0),
				this.minHeight,
			);
		}
		const maxNodeHeight =
			this.nodes.length > 0
				? Math.max(...this.nodes.map((node) => node.height))
				: 0;
		return Math.max(
			maxNodeHeight + this.renderer.toPDFUnit(this.totalPaddingY),
			this.minHeight,
		);
	}

	get totalHeight(): number {
		if (this.settings.fullHeight) {
			return super.totalHeight;
		}
		return this.height + this.renderer.toPDFUnit(this.settings.marginBottom);
	}

	/**
	 * @description Wraps the row content if the row is too wide.
	 * @returns {void}
	 */
	wrap(): void {
		if (this.settings.wrap === false && this.wraps.length === 0) return;
		const lines = this.settings.wrap
			? layoutRow(
					this.innerWidth,
					this.settings.columnGap,
					false,
					true,
					this.nodes.map((node) => node.width),
				)
			: [];
		this.wraps = [];
		if (!lines.at(-1)?.line) {
			for (const node of this.nodes) {
				if (node.parent !== this) node.setParent(this);
			}
			return;
		}
		// Keep the per-line PDF boxes (height, padding, paint and page-split
		// inputs) separate from Yoga's horizontal layout.
		for (const [index, { line }] of lines.entries()) {
			this.wraps[line] ??= new Row(this.renderer, this.settings).setParent(
				this,
			);
			this.wraps[line].addNode(this.nodes[index], true);
		}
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
	): Promise<void> {
		if (this.wraps.length > 0) {
			let currentY = y;
			for (let i = 0; i < this.wraps.length; i++) {
				const wrap = this.wraps[i];
				await wrap.render(x, currentY, lastElementOfDocument);
				currentY += wrap.height;
			}
			return;
		}
		await super.render(x, y, lastElementOfDocument);
		const height = this.height;
		if (this.settings.fillHeight)
			this.nodes.forEach((node) => {
				node.fixedHeight = height;
			});

		const positions = layoutRow(
			this.innerWidth,
			this.settings.columnGap,
			this.settings.justify === 'space-between',
			false,
			this.nodes.map((node) => node.width),
		);
		const childY = y + this.renderer.toPDFUnit(this.settings.paddingTop);
		for (const [i, { left }] of positions.entries()) {
			await this.nodes[i].render(
				x + this.renderer.toPDFUnit(this.settings.paddingX + left),
				childY,
			);
		}
	}
}
