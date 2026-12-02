import type { NodeSettings } from '../shared/types.ts';
import { Column } from './Column.ts';
import type { Node } from './Node.ts';
import { PageBreak } from './PageBreak.ts';
import type { Renderer } from './Renderer.ts';

/**
 * @class SplittableColumn
 * @description Column node for rendering multiple nodes in a column that can be split across multiple pages
 */
export class SplittableColumn extends Column {
	constructor(renderer: Renderer, settings: NodeSettings = {}) {
		super(renderer, settings);
	}

	get splittable(): boolean {
		return true;
	}

	get hasFlowBreak(): boolean {
		return this.children.some(
			(node) =>
				node instanceof PageBreak ||
				node.breakPageAfter ||
				(node instanceof SplittableColumn && node.hasFlowBreak),
		);
	}

	/**
	 * @description Split the column into multiple columns that fit on the page
	 * @param {Number} startingY the starting y position of the column
	 * @returns {Array<Column>} an array of columns that are split
	 */
	split(startingY: number, extraMargin = 0): Node[] {
		const padding = this.renderer.toPDFUnit(this.totalPaddingY);
		const pageHeight = this.renderer.doc.internal.pageSize.height;
		const freshY = this.renderer.totalPageMargins + padding + extraMargin;
		let currentY = startingY + padding;
		const splits: Node[] = [];
		let nodes: Node[] = [];
		const flush = (forced: boolean) => {
			if (nodes.length) {
				splits.push(
					new Column(this.renderer, {
						...this.settings,
						marginTop: splits.length ? 0 : this.settings.marginTop,
						marginBottom: forced ? 0 : this.settings.marginBottom,
						breakPageAfter: forced || this.breakPageAfter,
					}).addNodes(nodes),
				);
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
			if (node instanceof SplittableColumn && node.hasFlowBreak) {
				const parts = node.split(
					currentY + node.flowOffset(nodes.at(-1)),
					extraMargin + padding,
				);
				originalNodes.splice(i, 1, ...parts);
				i--;
				continue;
			}
			if (node.emptyFlowBox) {
				if (node.breakPageAfter) {
					if (nodes.length) flush(true);
					else if (!splits.length) {
						splits.push(node);
						currentY = freshY;
					}
				}
				continue;
			}
			const overflow =
				currentY + node.flowHeight + node.gapAfter(nodes.at(-1)) > pageHeight;
			if (
				overflow &&
				node.splittable &&
				node.flowHeight > pageHeight - freshY
			) {
				const parts = node.split(
					currentY + node.flowOffset(nodes.at(-1)),
					extraMargin + padding,
					!nodes.length,
				);
				if (parts.length && !(parts.length === 1 && parts[0] === node)) {
					originalNodes.splice(i + 1, 0, ...parts);
					continue;
				}
			}
			if (overflow) {
				const moved: Node[] = [];
				let movedHeight = 0;
				while (nodes.at(-1)?.dontBreakAfter) {
					const previous = nodes.at(-1);
					const added =
						previous.flowHeight + (moved[0] ?? node).gapAfter(previous);
					if (freshY + movedHeight + added + node.flowHeight > pageHeight)
						break;
					moved.unshift(nodes.pop());
					movedHeight += added;
				}
				flush(true);
				nodes = moved;
				currentY += movedHeight - node.gapAfter(moved.at(-1));
			}
			currentY += node.flowHeight + node.gapAfter(nodes.at(-1));
			nodes.push(node);
			if (node.breakPageAfter) flush(true);
		}
		flush(false);
		return splits;
	}
}
