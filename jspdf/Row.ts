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
		this.settings.columnGap = settings.columnGap ?? 0;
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
		if (this.wraps.length) {
			return this.wraps.map((line, i) =>
				new Row(this.renderer, {
					...line.settings,
					flexWrap: 'nowrap',
					marginTop: i === 0 ? this.settings.marginTop : 0,
					marginBottom:
						i === this.wraps.length - 1 ? this.settings.marginBottom : 0,
				}).addNodes(line.nodes),
			);
		}
		const padding = this.renderer.toPDFUnit(this.totalPaddingY);
		if (pageHeight - freshY - padding <= 0) return [this];
		const remaining = pageHeight - startingY - padding;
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
				node.flowHeight > pageHeight - start - padding
					? node.split(start + padding, extraMargin + padding)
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
						borderWidth: source.settings.borderWidth,
						borderColor: source.settings.borderColor,
						borderSides: source.settings.borderSides,
					});
				}),
			);
			part.endsPage = i < count - 1;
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
				this.wraps.reduce((prev, wrap) => prev + wrap.height, 0),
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
		const height =
			this.renderedAtHeight - this.renderer.toPDFUnit(this.totalPaddingY);
		const positions = layoutRow(
			this.innerWidth,
			this.settings.columnGap,
			this.settings.justifyContent === 'space-between',
			false,
			this.nodes.map((node) => node.width),
		);
		const childY = y + this.renderer.toPDFUnit(this.settings.paddingTop);
		for (const [i, { left }] of positions.entries()) {
			const node = this.nodes[i];
			const fixedHeight = node.fixedHeight;
			if (this.settings.fillHeight) node.fixedHeight = height;
			try {
				await node.render(
					x + this.renderer.toPDFUnit(this.settings.paddingLeft + left),
					childY,
				);
			} finally {
				node.fixedHeight = fixedHeight;
			}
		}
	}
}
