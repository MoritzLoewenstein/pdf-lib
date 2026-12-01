import type { NodeSettings } from '../shared/types.ts';
import { Column } from './Column.ts';
import type { Node } from './Node.ts';
import type { Renderer } from './Renderer.ts';

/**
 * @class SplittableColumn
 * @description Column node for rendering multiple nodes in a column that can be split across multiple pages
 */
export class SplittableColumn extends Column {
	#nodes: Node[] = [];
	#splittable = true;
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
	 * @param {Array<Node>} nodes the nodes to add to the column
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

	get splittable(): boolean {
		return this.#splittable;
	}
	get flowMarginTop(): number {
		return this.#nodes[0]?.flowMarginTop ?? 0;
	}
	get flowMarginBottom(): number {
		return this.#nodes.at(-1)?.flowMarginBottom ?? 0;
	}

	get height(): number {
		return Math.max(
			this.#nodes.reduce((prev, node) => {
				return prev + node.totalHeight;
			}, 0) + this.renderer.toPDFUnit(this.totalPaddingY),
			this.minHeight,
		);
	}

	/**
	 * @description Split the column into multiple columns that fit on the page
	 * @param {Number} startingY the starting y position of the column
	 * @returns {Array<Column>} an array of columns that are split
	 */
	split(startingY: number, extraMargin = 0, atPageStart = false): Column[] {
		const ownExtraMargin =
			this.renderer.toPDFUnit(this.totalPaddingY) +
			this.renderer.toPDFUnit(this.settings.marginBottom);
		let currentY = startingY + ownExtraMargin;

		const splits = [];
		let nodes: Node[] = [];
		const originalNodes = this.#nodes;
		for (let i = 0; i < originalNodes.length; i++) {
			const node = originalNodes[i];
			if (
				currentY +
					node.totalHeight -
					node.flowMarginBottom -
					(atPageStart && !nodes.length ? node.flowMarginTop : 0) >
				this.renderer.doc.internal.pageSize.height
			) {
				//to large for page
				if (
					node.splittable &&
					node.totalHeight - node.flowMarginTop - node.flowMarginBottom >
						this.renderer.doc.internal.pageSize.height -
							this.renderer.totalPageMargins
				) {
					//only every split rows if absolutely necessary since it doesn't fit on a whole page
					const splitted = node.split(
						currentY,
						extraMargin + ownExtraMargin,
						atPageStart && !nodes.length,
					);
					if (
						splitted.length > 0 &&
						!(splitted.length === 1 && splitted[0] === node)
					) {
						originalNodes.splice(i + 1, 0, ...splitted);
						continue;
					}
				}
				if (nodes.length > 0)
					splits.push(new Column(this.renderer, this.settings).addNodes(nodes));
				nodes = [];
				atPageStart = true;
				currentY =
					this.renderer.totalPageMargins +
					this.renderer.toPDFUnit(this.totalPaddingY) +
					extraMargin;

				if (splits.length > 0) {
					const lastSplit = splits[splits.length - 1];
					while (
						lastSplit.nodeLength > 0 &&
						lastSplit.lastNode.dontBreakAfter
					) {
						const lastElement = lastSplit.removeLastNode();
						if (lastElement) {
							nodes.push(lastElement);
							currentY += lastElement.totalHeight;
						}
					}
					nodes.reverse();
					currentY -= nodes[0]?.flowMarginTop ?? 0;
				}
			}
			currentY +=
				node.totalHeight -
				(atPageStart && !nodes.length ? node.flowMarginTop : 0);
			nodes.push(node);

			if (node.breakPageAfter) {
				splits.push(new Column(this.renderer, this.settings).addNodes(nodes));
				nodes = [];
				atPageStart = true;
				currentY =
					this.renderer.totalPageMargins +
					this.renderer.toPDFUnit(this.totalPaddingY) +
					extraMargin;
			}
		}
		if (nodes.length > 0) {
			splits.push(new Column(this.renderer, this.settings).addNodes(nodes));
		}
		return splits;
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
