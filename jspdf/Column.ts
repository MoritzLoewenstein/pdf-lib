import { applyColumnBasis, offset, prepareColumn } from '../shared/flex.ts';
import { alignment, type Resolved } from '../shared/node-settings.ts';
import type { ColumnSettings } from '../shared/types.ts';
import { Node } from './Node.ts';
import { PageBreak } from './PageBreak.ts';
import { Row } from './Row.ts';
import { GridLayout } from './Table.ts';

function hasBreakableTracks(node: Node): boolean {
	return (
		node.splittable &&
		(node instanceof Row ||
			node instanceof GridLayout ||
			(node instanceof Column && node.layoutChildren.some(hasBreakableTracks)))
	);
}

/**
 * @class Column
 * @description Column node for rendering multiple nodes in a column.
 */
export class Column extends Node {
	declare settings: Resolved<ColumnSettings>;
	protected children: Node[] = [];
	constructor(settings: ColumnSettings = {}) {
		super(settings);
	}

	get layoutChildren(): readonly Node[] {
		return this.children;
	}

	get splittable(): boolean {
		return (
			(this.settings.breakInside ?? 'auto') === 'auto' && this.fixedHeight < 0
		);
	}

	get hasFlowBreak(): boolean {
		return (
			this.splittable &&
			this.children.some(
				(node) =>
					node instanceof PageBreak ||
					node.endsPage ||
					(node instanceof Column && node.hasFlowBreak),
			)
		);
	}

	#gapBefore(node: Node, previous?: Node): number {
		if (
			!previous ||
			previous.endsPage ||
			previous instanceof PageBreak ||
			node instanceof PageBreak
		)
			return 0;
		return (
			node.gapAfter(previous) + (this.settings.rowGap ?? this.settings.gap ?? 0)
		);
	}

	split(startingY: number, extraMargin = 0): Node[] {
		if (!this.splittable) return [this];
		const padding = this.totalInsetY;
		const pageHeight = this.renderer.doc.internal.pageSize.height;
		const freshY = this.renderer.totalPageMargins + padding + extraMargin;
		let ancestor = this.parent;
		while (ancestor instanceof Column) ancestor = ancestor.parent;
		let currentY = startingY + padding;
		const splits: Node[] = [];
		let nodes: Node[] = [];
		const flush = (forced: boolean) => {
			if (nodes.length) {
				const part = new Column({
					...this.settings,
					breakInside: 'avoid',
					marginTop: splits.length ? 0 : this.settings.marginTop,
					marginBottom: forced ? 0 : this.settings.marginBottom,
				})
					.attach(this.renderer)
					.addNodes(nodes);
				part.endsPage = forced;
				splits.push(part);
			}
			nodes = [];
			currentY = freshY;
		};
		const originalNodes = [...this.children];
		for (let i = 0; i < originalNodes.length; i++) {
			const node = originalNodes[i];
			if (node instanceof PageBreak) {
				flush(false);
				splits.push(node);
				continue;
			}
			const previousNode = nodes.at(-1);
			const gap = this.#gapBefore(node, previousNode);
			const nodeY = currentY + gap - (previousNode ? node.flowMarginTop : 0);
			if (node instanceof Column && node.hasFlowBreak) {
				const parts = node.split(nodeY, extraMargin + padding);
				originalNodes.splice(i, 1, ...parts);
				i--;
				continue;
			}
			if (node.emptyFlowBox) {
				if (node.endsPage) {
					if (nodes.length) flush(true);
					else if (!splits.length) {
						splits.push(node);
						currentY = freshY;
					}
				}
				continue;
			}
			const overflow = currentY + node.flowHeight + gap > pageHeight;
			if (
				overflow &&
				node.splittable &&
				node.fixedHeight < 0 &&
				(ancestor instanceof Row ||
					node.flowHeight > pageHeight - freshY ||
					hasBreakableTracks(node))
			) {
				const parts = node.split(nodeY, extraMargin + padding, !nodes.length);
				if (parts.length && !(parts.length === 1 && parts[0] === node)) {
					originalNodes.splice(i + 1, 0, ...parts);
					continue;
				}
			}
			if (overflow) {
				const moved: Node[] = [];
				let movedHeight = 0;
				while (nodes.at(-1)?.breakAfter === 'avoid') {
					const previous = nodes[nodes.length - 1];
					const added =
						previous.flowHeight + this.#gapBefore(moved[0] ?? node, previous);
					if (freshY + movedHeight + added + node.flowHeight > pageHeight)
						break;
					nodes.pop();
					moved.unshift(previous);
					movedHeight += added;
				}
				flush(true);
				nodes = moved;
				currentY += movedHeight;
			} else currentY += gap;
			currentY += node.flowHeight;
			nodes.push(node);
			if (node.endsPage) flush(true);
		}
		flush(false);
		return splits;
	}

	/**
	 * @description Add a node to the column
	 * @param {Node} node the node to add to the column
	 * @returns {Column} The column instance
	 */
	addNode(node: Node): this {
		applyColumnBasis(node, this);
		this.children.push(node.setParent(this));
		return this;
	}

	/**
	 * @description Add multiple nodes to the column
	 * @param {Node} nodes the nodes to add to the column
	 * @returns {Column} The column instance
	 */
	addNodes(nodes: Node[]): this {
		for (const node of nodes) this.addNode(node);
		return this;
	}

	async prepareForRender(): Promise<void> {
		await prepareColumn(this.children, this, this.settings.alignItems);
		for (const node of this.children) this.renderer.omitEmptyBodyNode(node);
	}

	get height(): number {
		const nodes = this.children.filter((node) => !node.emptyFlowBox);
		return Math.max(this.#contentHeight(nodes), this.minHeight);
	}

	#contentHeight(nodes: Node[]): number {
		return nodes.reduce(
			(height, node, i) =>
				height + node.flowHeight + this.#gapBefore(node, nodes[i - 1]),
			this.totalInsetY,
		);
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
		let currentY = y + this.insets.top;
		const nodes = this.children.filter((node) => !node.emptyFlowBox);
		const { justifyContent, alignItems } = this.settings;
		const free =
			this.fixedHeight >= 0 || this.minHeight || this.settings.fillLastPage
				? Math.max(0, (this.renderedAtHeight ?? 0) - this.#contentHeight(nodes))
				: 0;
		const grow =
			free && nodes.reduce((sum, n) => sum + (n.settings.flexGrow ?? 0), 0);
		const autoCount =
			free && !grow
				? nodes.filter((n) => n.settings.marginTop === 'auto').length
				: 0;
		const extra = grow || autoCount ? 0 : free;
		currentY += offset(justifyContent, extra);
		for (const [i, node] of nodes.entries()) {
			const previous = nodes[i - 1];
			if (autoCount && node.settings.marginTop === 'auto')
				currentY += free / autoCount;
			if (i && justifyContent === 'space-between')
				currentY += extra / (nodes.length - 1);
			currentY += this.#gapBefore(node, previous);
			const nodeY = currentY - (previous ? node.flowMarginTop : 0);
			const align = alignment(alignItems, node.settings.alignSelf);
			const left = align ? offset(align, this.innerWidth - node.width) : 0;
			const fixed = node.fixedHeight;
			if (grow && node.settings.flexGrow)
				node.fixedHeight =
					node.flowHeight + (free * node.settings.flexGrow) / grow;
			try {
				await node.render(x + this.insets.left + left, nodeY, false, i === 0);
				currentY += node.flowHeight;
			} finally {
				node.fixedHeight = fixed;
			}
		}
	}
}
