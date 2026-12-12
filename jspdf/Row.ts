import { offset, prepareRow } from '../shared/flex.ts';
import {
	alignment,
	type Resolved,
	rowSettings,
} from '../shared/node-settings.ts';
import type { RowSettings } from '../shared/types.ts';
import { layoutRow } from '../yoga/layout.ts';
import { Node } from './Node.ts';

export type { RowSettings } from '../shared/types.ts';

/**
 * @class Row
 * @description Row node for rendering multiple nodes in a row.
 */
export class Row extends Node {
	declare settings: Resolved<RowSettings, 'columnGap' | 'rowGap'>;
	nodes: Node[] = [];
	wraps: Row[] = [];

	constructor(settings: RowSettings = {}) {
		super(rowSettings(settings));
	}

	get layoutChildren(): readonly Node[] {
		return this.nodes;
	}

	get splittable(): boolean {
		return (
			(this.settings.breakInside ?? 'auto') === 'auto' && this.fixedHeight < 0
		);
	}

	split(startingY: number, extraMargin = 0): Row[] {
		const pageHeight = this.renderer.doc.internal.pageSize.height;
		const freshY = this.renderer.totalPageMargins + extraMargin;
		if (!this.splittable || this.flowHeight <= pageHeight - freshY)
			return [this];
		const insets = this.totalInsetY;
		if (this.wraps.length) {
			const fresh = pageHeight - freshY - insets;
			const groups: Row[][] = [];
			let remaining = pageHeight - startingY - insets;
			let group: Row[] = [];
			for (const line of this.wraps) {
				if (group.length) remaining -= this.settings.rowGap;
				if (line.height > remaining) {
					if (group.length) groups.push(group);
					group = [];
					remaining = fresh;
				}
				group.push(line);
				remaining -= line.height;
			}
			if (group.length) groups.push(group);
			return groups.map((lines, i) => {
				const last = i === groups.length - 1;
				const tall = lines.length === 1 && lines[0].height > fresh;
				const part = new Row({
					...this.settings,
					flexWrap: 'nowrap',
					breakInside: tall ? 'auto' : 'avoid',
					marginTop: i === 0 ? this.settings.marginTop : 0,
					marginBottom: last ? this.settings.marginBottom : 0,
				}).attach(this.renderer);
				if (tall) part.addNodes(lines[0].nodes);
				else part.wraps = lines.map((line) => line.setParent(part));
				part.endsPage = !last;
				return part;
			});
		}
		if (pageHeight - freshY - insets <= 0) return [this];
		const remaining = pageHeight - startingY - insets;
		// An intact cell that needs more room moves the first fragment to a fresh page.
		const start = this.nodes.some(
			(node) =>
				(!node.splittable || node.fixedHeight >= 0) &&
				node.flowHeight > remaining,
		)
			? freshY
			: startingY;
		const columns = this.nodes.map((node) => {
			const parts =
				node.splittable &&
				node.fixedHeight < 0 &&
				node.flowHeight > pageHeight - start - insets
					? node.split(start + insets, extraMargin + insets)
					: [node];
			return parts.length ? parts : [node];
		});
		const count = Math.max(0, ...columns.map((parts) => parts.length));
		if (count <= 1) return [this];
		return Array.from({ length: count }, (_, i) => {
			const part = new Row({
				...this.settings,
				flexWrap: 'nowrap',
				breakInside: 'avoid',
				marginTop: i === 0 ? this.settings.marginTop : 0,
			})
				.attach(this.renderer)
				.addNodes(
					columns.map((parts, column) => {
						if (parts[i]) return parts[i];
						const source = this.nodes[column];
						return new Node({
							width: source.width,
							alignSelf: 'stretch',
							backgroundColor: source.settings.backgroundColor,
							border: source.settings.border,
							borderWidth: source.settings.borderWidth,
							borderColor: source.settings.borderColor,
							borderStyle: source.settings.borderStyle,
							borderRadius: source.settings.borderRadius,
							borderTopLeftRadius: source.settings.borderTopLeftRadius,
							borderTopRightRadius: source.settings.borderTopRightRadius,
							borderBottomRightRadius: source.settings.borderBottomRightRadius,
							borderBottomLeftRadius: source.settings.borderBottomLeftRadius,
							borderTop: source.settings.borderTop,
							borderRight: source.settings.borderRight,
							borderBottom: source.settings.borderBottom,
							borderLeft: source.settings.borderLeft,
						});
					}),
				);
			part.endsPage = i < count - 1 || this.endsPage;
			return part;
		});
	}

	/**
	 * @description Add a node to the row
	 * @param {Node} node the node to add to the row
	 * @returns {Row} The row instance
	 */
	addNode(node: Node): this {
		this.nodes.push(node.setParent(this));
		return this;
	}

	/**
	 * @description Add multiple nodes to the row
	 * @param {Node} nodes the nodes to add to the row
	 * @returns {Row} The row instance
	 */
	addNodes(nodes: Node[] = []): this {
		for (const node of nodes) this.addNode(node);
		return this;
	}

	async prepareForRender(): Promise<void> {
		await prepareRow(this.nodes, this.innerWidth, this.settings, Node);
		this.wrap();
	}

	get height(): number {
		if (this.wraps.length > 0) {
			return Math.max(
				this.wraps.reduce(
					(prev, wrap) => prev + wrap.height,
					this.totalInsetY,
				) +
					(this.wraps.length - 1) * this.settings.rowGap,
				this.minHeight,
			);
		}
		const maxNodeHeight =
			this.nodes.length > 0
				? Math.max(
						...this.nodes.map((node) =>
							Math.max(node.height, node.fixedHeight),
						),
					)
				: 0;
		return Math.max(maxNodeHeight + this.totalInsetY, this.minHeight);
	}

	/**
	 * @description Wraps the row content if the row is too wide.
	 * @returns {void}
	 */
	wrap(): void {
		if (this.settings.flexWrap !== 'wrap' && this.wraps.length === 0) return;
		const lines =
			this.settings.flexWrap === 'wrap'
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
		// Wrap tracks inside a single decorated box, not one box per line.
		for (const [index, { line }] of lines.entries()) {
			this.wraps[line] ??= new Row({
				width: this.innerWidth,
				justifyContent: this.settings.justifyContent,
				columnGap: this.settings.columnGap,
				alignItems: this.settings.alignItems,
			}).setParent(this);
			this.wraps[line].addNode(this.nodes[index]);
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
		await super.render(x, y, lastElementOfDocument);
		if (this.wraps.length > 0) {
			const childX = x + this.insets.left;
			let currentY = y + this.insets.top;
			for (let i = 0; i < this.wraps.length; i++) {
				const wrap = this.wraps[i];
				await wrap.render(childX, currentY, lastElementOfDocument);
				currentY += wrap.height + this.settings.rowGap;
			}
			return;
		}
		const height = (this.renderedAtHeight ?? this.height) - this.totalInsetY;
		const positions = layoutRow(
			this.innerWidth,
			this.settings.columnGap,
			this.settings.justifyContent === 'space-between',
			false,
			this.nodes.map((node) => node.width),
		);
		const childY = y + this.insets.top;
		const last = positions.at(-1);
		const shift = last
			? offset(
					this.settings.justifyContent,
					this.innerWidth - last.left - this.nodes[positions.length - 1].width,
				)
			: 0;
		for (const [i, { left }] of positions.entries()) {
			const node = this.nodes[i];
			const fixedHeight = node.fixedHeight;
			const align = alignment(
				this.settings.alignItems,
				node.settings.alignSelf,
			);
			if (align === 'stretch') node.fixedHeight = height;
			const top =
				align === 'center' || align === 'flex-end'
					? offset(align, height - node.flowHeight)
					: 0;
			try {
				await node.render(x + (this.insets.left + left) + shift, childY + top);
			} finally {
				node.fixedHeight = fixedHeight;
			}
		}
	}
}
