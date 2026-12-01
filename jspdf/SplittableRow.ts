import { Node } from './Node.ts';
import type { Renderer } from './Renderer.ts';
import type { RowSettings } from './Row.ts';
import { Row } from './Row.ts';

type SplitRowNode = Node | { empty: true; node: Node };

export class SplittableRow extends Row {
	constructor(renderer: Renderer, settings: RowSettings = {}) {
		super(renderer, settings);
	}

	get splittable(): boolean {
		return true;
	}

	/**
	 * @description Split the row into multiple rows that fit on the page
	 * @param {Number} startingY the starting y position of the row
	 * @returns {Array<Column>} an array of rows that are split
	 */
	split(startingY: number, extraMargin = 0): Row[] {
		const ownExtraMargin =
			this.renderer.toPDFUnit(this.totalPaddingY) +
			this.renderer.toPDFUnit(this.settings.marginBottom);
		const currentY = startingY + ownExtraMargin;

		this.renderer.toPDFUnit(this.settings.marginBottom);
		const splits = [];
		let nodesLeft: SplitRowNode[][] | undefined = this.nodes.map((node) => [
			node,
		]);

		let availableHeight = this.renderer.doc.internal.pageSize.height - currentY;
		while (nodesLeft !== undefined) {
			const newRow = new Row(this.renderer, this.settings);
			const newNodesLeft: SplitRowNode[][] = [];
			nodesLeft.forEach((nodeArray) => {
				const nodeOrPlaceholder = nodeArray[0];
				if (
					typeof nodeOrPlaceholder === 'object' &&
					'empty' in nodeOrPlaceholder &&
					nodeOrPlaceholder.empty === true
				) {
					newRow.addNode(
						new Node(this.renderer, {
							width: nodeOrPlaceholder.node.width,
							fullHeight: true,
							backgroundColor: nodeOrPlaceholder.node.settings.backgroundColor,
							border: nodeOrPlaceholder.node.settings.border,
						}),
					);
					newNodesLeft.push([{ empty: true, node: nodeOrPlaceholder.node }]);
					return;
				}
				const node = nodeOrPlaceholder as Node;
				if (node.totalHeight > availableHeight) {
					if (node.splittable) {
						const splitted = node.split(currentY, extraMargin + ownExtraMargin);
						if (splitted.length > 0) {
							newRow.addNode(splitted[0]);
							const rest = splitted.slice(1);
							if (rest.length > 0) newNodesLeft.push(rest);
							else newNodesLeft.push([{ empty: true, node: splitted[0] }]);
						}
					} else {
						newRow.addNode(node);
						if (nodeArray.length > 1) newNodesLeft.push(nodeArray.slice(1));
						else newNodesLeft.push([{ empty: true, node }]);
						console.error('Node is not splittable. Pushing anyway.');
					}
				} else {
					newRow.addNode(node);
					if (nodeArray.length > 1) newNodesLeft.push(nodeArray.slice(1));
					else newNodesLeft.push([{ empty: true, node }]);
				}
			});
			splits.push(newRow);
			availableHeight =
				this.renderer.doc.internal.pageSize.height -
				(this.renderer.totalPageMargins +
					this.renderer.toPDFUnit(this.totalPaddingY));
			nodesLeft = newNodesLeft;
			const fullNodesLeft = nodesLeft.filter((node) =>
				node.reduce((prev, current) => {
					if (
						typeof current === 'object' &&
						'empty' in current &&
						current.empty === true
					) {
						return false;
					}
					return prev;
				}, true),
			);
			if (fullNodesLeft.length === 0) nodesLeft = undefined;
		}
		if (
			this.totalHeight <
			this.renderer.doc.internal.pageSize.height -
				this.renderer.totalPageMargins
		) {
			return [this];
		}
		return splits;
	}
}
