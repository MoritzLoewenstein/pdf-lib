import type { Diagnostic } from '../shared/layout-diagnostics.ts';
import { richTextSettings } from '../shared/node-settings.ts';
import { type Grid, Table } from '../shared/nodes.ts';
import { paragraphBlock, type RichText } from '../shared/rich-text.ts';
import { type GridTracks, gridGeometry, isEmptyCell } from '../shared/table.ts';
import { paragraphStyle } from './delta-to-typst.ts';
import { Column, Node, typstInset } from './nodes.ts';
import type { Renderer } from './renderer.ts';

function cellStyle(renderer: Renderer, warnings?: Diagnostic[]) {
	const { runs, wrap } = paragraphStyle(
		{
			...richTextSettings({ fontSize: renderer.fontSize }),
			lineHeight: renderer.lineHeight,
			fontFamily: renderer.fontFamily(),
			language: renderer.language,
			autoLinkBehavior: renderer.autoLinkBehavior,
		},
		(face) => renderer.fontFamily(undefined, face, warnings),
	);
	return {
		wrap,
		cellBody: (content: RichText) =>
			isEmptyCell(content) ? '' : runs(paragraphBlock(content)),
	};
}

// Typst clamps overfull lines. For wrapping content, probe slightly wider
// for overflow but always take the height at the actual column width.
export function cellMeasurement(renderer: Renderer) {
	const { wrap } = cellStyle(renderer);
	return `#let cell-size(w, content) = {
		let body = [${wrap('#par(content)')}]
		let size = measure(body)
		if size.width <= w { (size.height / 1pt, size.width / 1pt) }
		else { (measure(body, width: w).height / 1pt, measure(body, width: w + 0.05pt).width / 1pt) }
	}\n`;
}

/** @internal Shared native rendering and preflight for Grid and Table. */
export class GridLayout extends Node {
	readonly #tracks: GridTracks;
	readonly #element: 'table' | 'grid';
	readonly #children: Node[];
	readonly #sources: string[] = [];
	#cellWidths: number[][] = [];
	#rowHeights?: number[];

	constructor(grid: Grid, tracks: GridTracks, children: Node[]) {
		const { settings } = grid;
		const { top, right, bottom, left } = tracks.padding;
		super({
			width: 0,
			marginTop: settings.marginTop,
			marginBottom: settings.marginBottom,
			paddingTop: top,
			paddingRight: right,
			paddingBottom: bottom,
			paddingLeft: left,
		});
		this.#tracks = tracks;
		this.#element = grid instanceof Table ? 'table' : 'grid';
		this.#children = children;
		for (const child of children) child.setParent(this);
	}

	get layoutChildren() {
		return this.#children;
	}

	async prepareForRender() {
		const { width, cellWidths } = gridGeometry(
			this.#tracks,
			this.parent?.innerWidth ?? this.renderer.contentWidth,
		);
		this.settings.width = width;
		this.#cellWidths = cellWidths;
		this.#rowHeights = undefined;
		if (!this.#children.length) return;
		for (const [i, row] of this.#tracks.cellRows.entries()) {
			for (const [j, { child }] of row.entries()) {
				if (child === undefined) continue;
				this.#children[child].settings.width = cellWidths[i][j];
			}
		}
		// Prepare siblings together so intrinsic widths share one compiler query.
		await Promise.all(
			this.#children.map(async (body, child) => {
				await body.prepareForRender();
				// A top-aligned, indivisible cell already contains a full-width column.
				const [node] = body.layoutChildren;
				if (
					this.#tracks.alignItems === 'start' &&
					node instanceof Column &&
					node.width === body.width &&
					node.fixedHeight < 0 &&
					!node.minHeight &&
					!node.emptyFlowBox &&
					!node.flowMarginTop &&
					!node.flowMarginBottom
				) {
					this.#sources[child] = await node.toTypst();
					return;
				}
				// Align the cell box, not the contents of its fixed-height descendants.
				this.#sources[child] =
					`#block(breakable: false)[#align(top)[${await body.toTypst()}]]`;
			}),
		);
	}

	get splittable(): boolean {
		return true;
	}
	protected get hasBodyContent() {
		// A fixed track or vertical cell inset guarantees positive height,
		// even when all cells are empty. Leave zero-inset auto rows to Typst.
		const { rows, cellRows } = this.#tracks;
		if (
			rows.some((row) => row !== 'auto') ||
			cellRows.some((row) => row.some(({ inset }) => inset.top || inset.bottom))
		)
			return true;
		return undefined;
	}

	async toTypst(...args: Parameters<Node['toTypst']>) {
		return `#align(left)[${await super.toTypst(...args)}]`;
	}

	protected async content(): Promise<string> {
		const { renderer } = this;
		const { cellBody, wrap } = cellStyle(renderer, this.warnings);
		const {
			cellRows: cells,
			columns,
			headerRows,
			columnGap,
			rowGap,
			alignItems,
			cellBorderWidth,
			emptyCells,
		} = this.#tracks;
		const align = { start: 'top', center: 'horizon', end: 'bottom' }[
			alignItems
		];
		const columnSpec = columns.map((col) =>
			typeof col === 'number' ? renderer.length(col) : `${col.fr}fr`,
		);
		// Parent probes can request markup before this grid has been measured.
		const rows = this.#rowHeights ?? this.#tracks.rows;
		// Typst repeats the last track for any remaining rows.
		let count = rows.length;
		while (count > 1 && rows[count - 2] === rows[count - 1]) count--;
		const tracks = rows
			.slice(0, count)
			.map((row) => (row === 'auto' ? row : renderer.length(row)));
		const rowSpec =
			count === 1 && tracks[0] === 'auto'
				? ''
				: `rows: (${tracks.join(', ')},), `;
		const stroke = cellBorderWidth ? renderer.length(cellBorderWidth) : 'none';
		const perCellStroke = emptyCells === 'hide' && cellBorderWidth > 0;
		const defaultInset = typstInset(cells[0][0].inset);
		// Keep column order physical, but let paragraphs follow the document language.
		const direction = renderer.language ? '#set text(dir: auto)\n' : '';
		const cellSpec = (rows: typeof cells) =>
			rows
				.flat()
				.map(({ content, child, colSpan, inset }) => {
					const source =
						child === undefined ? cellBody(content) : this.#sources[child];
					const sides = typstInset(inset);
					const args = [
						colSpan > 1 && `colspan: ${colSpan}`,
						sides !== defaultInset && `inset: ${sides}`,
						perCellStroke && source && `stroke: ${stroke}`,
					].filter(Boolean);
					const body = child === undefined ? `#par[${source}]` : source;
					return `cell${args.length ? `(${args.join(', ')})` : ''}[${source ? direction + body : ''}]`;
				})
				.join(',\n');
		const header = headerRows
			? `table.header(repeat: true, ${cellSpec(cells.slice(0, headerRows))}),\n`
			: '';
		return wrap(
			`#[#let cell = ${this.#element}.cell.with(breakable: false)\n${direction ? '#set text(dir: ltr)\n' : ''}#${this.#element}(columns: (${columnSpec.join(', ')},), ${rowSpec}inset: ${defaultInset}, column-gutter: ${renderer.length(columnGap)}, row-gutter: ${renderer.length(rowGap)}, align: ${align} + left, stroke: ${perCellStroke ? 'none' : stroke},\n${header}${cellSpec(cells.slice(headerRows))}\n)]`,
		);
	}

	/** @internal Measure cell content, not a separate table for each header + row. */
	fitProbes(measure: (expression: string) => number) {
		const { cellBody } = cellStyle(this.renderer, this.warnings);
		return this.#tracks.cellRows.map((row, i) =>
			row.map(({ content, child }, j) => {
				if (child !== undefined)
					return measure(
						`(measure(block(width: ${this.#cellWidths[i][j]}pt)[${this.#sources[child]}]).height / 1pt, 0)`,
					);
				const source = cellBody(content);
				return source
					? measure(`cell-size(${this.#cellWidths[i][j]}pt, [${source}])`)
					: undefined;
			}),
		);
	}

	/** @internal Each cell spans one row, so its tallest padded paragraph sets the auto height. */
	checkFit(
		probes: (number | undefined)[][],
		sizes: [number, number][],
		limit: number,
		breakable: boolean,
	): Omit<Diagnostic, 'path'> | undefined {
		const { rows, headerRows, rowGap, cellRows } = this.#tracks;
		const name = this.#element === 'table' ? 'Table' : 'Grid';
		const heights: number[] = [];
		for (const [i, row] of cellRows.entries()) {
			let height = 0;
			for (const [j, { inset }] of row.entries()) {
				const index = probes[i][j];
				const [h, w] = index === undefined ? [0, 0] : sizes[index];
				if (w > this.#cellWidths[i][j] + 0.01)
					return {
						code: 'horizontal-overflow',
						message: `${name} row ${i + 1}, cell ${j + 1} content exceeds its available width.`,
					};
				height = Math.max(height, h + inset.top + inset.bottom);
			}
			heights.push(height);
		}
		const tracks = rows.map((row, i) => (row === 'auto' ? heights[i] : row));
		if (breakable) {
			const header =
				tracks.slice(0, headerRows).reduce((sum, h) => sum + h, 0) +
				Math.max(0, headerRows - 1) * rowGap;
			const available = limit - this.totalInsetY + 0.01;
			if (rows.length === headerRows && header > available)
				return {
					code: 'vertical-overflow',
					message: 'Table header does not fit in a fresh page body.',
				};
			for (let i = headerRows; i < rows.length; i++) {
				if (header + (headerRows ? rowGap : 0) + tracks[i] > available)
					return {
						code: 'vertical-overflow',
						message: `${name} row ${i + 1}${headerRows ? ' and its repeated header' : ''} do not fit in a fresh page body.`,
					};
			}
		}
		for (const [i, row] of rows.entries()) {
			if (row !== 'auto' && heights[i] > row + 0.01)
				return {
					code: 'vertical-overflow',
					message: `${name} row ${i + 1} content exceeds its track height.`,
				};
		}
		this.#rowHeights = tracks;
	}
}
