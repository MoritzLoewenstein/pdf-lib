import type { NodeSettings } from '../shared/types.ts';
import { Node } from './Node.ts';
import type { Renderer } from './Renderer.ts';

/**
 * @class Column
 * @description Column node for rendering multiple nodes in a column.
 */
export class Column extends Node {
	protected children: Node[] = [];
	constructor(renderer: Renderer, settings: NodeSettings = {}) {
		super(renderer, settings);
	}

	/**
	 * @description Add a node to the column
	 * @param {Node} node the node to add to the column
	 * @returns {Column} The column instance
	 */
	addNode(node: Node): this {
		this.children.push(node);
		node.setParent(this);
		return this;
	}

	/**
	 * @description Add multiple nodes to the column
	 * @param {Node} nodes the nodes to add to the column
	 * @returns {Column} The column instance
	 */
	addNodes(nodes: Node[]): this {
		this.children.push(...nodes);
		nodes.forEach((node) => {
			node.setParent(this);
		});
		return this;
	}

	async prepareForRender(): Promise<void> {
		await Promise.all(this.children.map((node) => node.prepareForRender()));
		for (const node of this.children) this.renderer.omitEmptyBodyNode(node);
	}

	get height(): number {
		const nodes = this.children.filter((node) => !node.emptyFlowBox);
		return Math.max(
			nodes.reduce(
				(height, node, i) =>
					height + node.flowHeight + node.gapAfter(nodes[i - 1]),
				this.renderer.toPDFUnit(this.totalPaddingY),
			),
			this.minHeight,
		);
	}

	get nodeLength(): number {
		return this.children.length;
	}

	get lastNode(): Node {
		return this.children.at(-1);
	}

	/**
	 * @description Remove the last node from the column
	 * @returns {Node} The last node of the column
	 */
	removeLastNode(): Node | undefined {
		return this.children.pop();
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
		const nodes = this.children.filter((node) => !node.emptyFlowBox);
		for (const [i, node] of nodes.entries()) {
			const previous = nodes[i - 1];
			let nodeY = currentY + node.flowOffset(previous);
			if (i === nodes.length - 1 && node.floatBottom) {
				nodeY =
					y +
					this.height -
					node.flowHeight -
					(previous ? node.flowMarginTop : 0);
			}

			await node.render(
				x + this.renderer.toPDFUnit(this.settings.paddingX),
				nodeY,
				false,
				i === 0,
			);
			currentY += node.flowHeight + node.gapAfter(previous);
		}
	}
}
