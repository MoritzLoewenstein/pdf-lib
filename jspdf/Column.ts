import type { NodeSettings } from '../shared/types.ts';
import { Node } from './Node.ts';
import type { Renderer } from './Renderer.ts';

/**
 * @class Column
 * @description Column node for rendering multiple nodes in a column.
 */
export class Column extends Node {
	#nodes: Node[] = [];
	constructor(renderer: Renderer, settings: NodeSettings = {}) {
		super(renderer, settings);
	}

	/**
	 * @description Add a node to the column
	 * @param {Node} node the node to add to the column
	 * @returns {Column} The column instance
	 */
	addNode(node: Node): this {
		this.#nodes.push(node);
		node.setParent(this);
		return this;
	}

	/**
	 * @description Add multiple nodes to the column
	 * @param {Node} nodes the nodes to add to the column
	 * @returns {Column} The column instance
	 */
	addNodes(nodes: Node[]): this {
		this.#nodes.push(...nodes);
		nodes.forEach((node) => {
			node.setParent(this);
		});
		return this;
	}

	async prepareForRender(): Promise<void> {
		await Promise.all(this.#nodes.map((node) => node.prepareForRender()));
	}

	get height(): number {
		return Math.max(
			this.#nodes.reduce((prev, node) => {
				return prev + node.totalHeight;
			}, 0) + this.renderer.toPDFUnit(this.totalPaddingY),
			this.minHeight,
		);
	}

	get nodeLength(): number {
		return this.#nodes.length;
	}

	get lastNode(): Node {
		return this.#nodes[this.#nodes.length - 1];
	}
	get flowMarginTop(): number {
		return this.#nodes[0]?.flowMarginTop ?? 0;
	}
	get flowMarginBottom(): number {
		return this.lastNode?.flowMarginBottom ?? 0;
	}
	protected heightForRender(atPageStart: boolean): number {
		return atPageStart
			? Math.max(this.minHeight, this.height - this.flowMarginTop)
			: this.height;
	}

	/**
	 * @description Remove the last node from the column
	 * @returns {Node} The last node of the column
	 */
	removeLastNode(): Node | undefined {
		return this.#nodes.pop();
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
		await super.render(x, y, lastElementOfDocument, atPageStart);
		let currentY = y + this.renderer.toPDFUnit(this.settings.paddingTop);
		for (let i = 0; i < this.#nodes.length; i++) {
			const node = this.#nodes[i];
			if (i === this.#nodes.length - 1 && node.floatBottom) {
				const alternativeY = y + this.height - node.totalHeight;
				currentY = alternativeY;
			}

			await node.render(
				x + this.renderer.toPDFUnit(this.settings.paddingX),
				currentY,
				false,
				atPageStart && i === 0,
			);
			currentY +=
				node.totalHeight - (atPageStart && i === 0 ? node.flowMarginTop : 0);
		}
	}
}
