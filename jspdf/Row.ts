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
		this.settings.justifyContent = settings.justifyContent ?? 'space-between';
		this.settings.columnGap = this.settings.columnGap ?? 0;
		this.settings.flexWrap = settings.flexWrap ?? 'nowrap';
		this.settings.fillHeight = settings.fillHeight ?? true;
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
		const insets = this.renderer.toPDFUnit(this.totalInsetY);
		if (this.wraps.length) {
			const fresh = pageHeight - freshY - insets;
			const groups: Row[][] = [];
			let remaining = pageHeight - startingY - insets;
			let group: Row[] = [];
			for (const line of this.wraps) {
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
				const part = new Row(this.renderer, {
					...this.settings,
					flexWrap: 'nowrap',
					breakInside: tall ? 'auto' : 'avoid',
					marginTop: i === 0 ? this.settings.marginTop : 0,
					marginBottom: last ? this.settings.marginBottom : 0,
				});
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
			const part = new Row(this.renderer, {
				...this.settings,
				flexWrap: 'nowrap',
				breakInside: 'avoid',
				marginTop: i === 0 ? this.settings.marginTop : 0,
			}).addNodes(
				columns.map((parts, column) => {
					if (parts[i]) return parts[i];
					const source = this.nodes[column];
					return new Node(this.renderer, {
						width: source.width,
						fullHeight: true,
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
				this.wraps.reduce(
					(prev, wrap) => prev + wrap.height,
					this.renderer.toPDFUnit(this.totalInsetY),
				),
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
		return Math.max(
			maxNodeHeight + this.renderer.toPDFUnit(this.totalInsetY),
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
			this.wraps[line] ??= new Row(this.renderer, {
				width: this.innerWidth,
				justifyContent: this.settings.justifyContent,
				columnGap: this.settings.columnGap,
				fillHeight: this.settings.fillHeight,
			}).setParent(this);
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
		await super.render(x, y, lastElementOfDocument);
		if (this.wraps.length > 0) {
			const childX = x + this.renderer.toPDFUnit(this.insets.left);
			let currentY = y + this.renderer.toPDFUnit(this.insets.top);
			for (let i = 0; i < this.wraps.length; i++) {
				const wrap = this.wraps[i];
				await wrap.render(childX, currentY, lastElementOfDocument);
				currentY += wrap.height;
			}
			return;
		}
		const height =
			this.renderedAtHeight - this.renderer.toPDFUnit(this.totalInsetY);
		const positions = layoutRow(
			this.innerWidth,
			this.settings.columnGap,
			this.settings.justifyContent === 'space-between',
			false,
			this.nodes.map((node) => node.width),
		);
		const childY = y + this.renderer.toPDFUnit(this.insets.top);
		for (const [i, { left }] of positions.entries()) {
			const node = this.nodes[i];
			const fixedHeight = node.fixedHeight;
			if (this.settings.fillHeight) node.fixedHeight = height;
			try {
				await node.render(
					x + this.renderer.toPDFUnit(this.insets.left + left),
					childY,
				);
			} finally {
				node.fixedHeight = fixedHeight;
			}
		}
	}
}
