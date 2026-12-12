import type { Diagnostic } from '../shared/layout-diagnostics.ts';
import { richTextSettings } from '../shared/node-settings.ts';
import { paragraphBlock } from '../shared/rich-text.ts';
import {
	type GridCell,
	type GridSettings,
	gridGeometry,
	gridTracks,
	isEmptyCell,
	type TableCell,
	type TableSettings,
} from '../shared/table.ts';
import { paragraphStyle } from './delta-to-typst.ts';
import { Node, typstInset } from './nodes.ts';
import type { Renderer } from './renderer.ts';

export {
	GridCell,
	type GridCellSettings,
	type GridSettings,
	TableCell,
	type TableSettings,
} from '../shared/table.ts';

function cellStyle(renderer: Renderer) {
	const { runs, wrap } = paragraphStyle(
		{
			...richTextSettings({}, renderer.fontSize),
			fontFamily: renderer.fontFamily(),
			language: renderer.language,
			autoLinkBehavior: renderer.autoLinkBehavior,
		},
		(face) => renderer.fontFamily(undefined, face),
	);
	return {
		wrap,
		cellBody: (content: GridCell['content']) =>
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
	readonly #tracks: ReturnType<typeof gridTracks>;
	readonly #element: 'table' | 'grid';
	#cellWidths: number[][] = [];
	#rowHeights?: number[];

	constructor(
		renderer: Renderer,
		cells: readonly GridCell[],
		settings: TableSettings,
		element: 'table' | 'grid',
	) {
		const table = element === 'table';
		const tracks = gridTracks(
			cells,
			settings,
			table,
			table ? renderer.tableCell : renderer.gridCell,
		);
		const { top, right, bottom, left } = tracks.padding;
		super(renderer, {
			marginTop: settings.marginTop,
			marginBottom: settings.marginBottom,
			paddingTop: top,
			paddingRight: right,
			paddingBottom: bottom,
			paddingLeft: left,
		});
		this.#tracks = tracks;
		this.#element = element;
	}

	async prepareForRender() {
		const { width, cellWidths } = gridGeometry(
			this.#tracks,
			this.parent?.innerWidth ?? this.renderer.contentWidth,
		);
		this.settings.width = width;
		this.#cellWidths = cellWidths;
		this.#rowHeights = undefined;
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
		const { cellBody, wrap } = cellStyle(renderer);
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
				.map(({ content, colSpan, inset }) => {
					const source = cellBody(content);
					const sides = typstInset(inset);
					const args = [
						colSpan > 1 && `colspan: ${colSpan}`,
						sides !== defaultInset && `inset: ${sides}`,
						perCellStroke && source && `stroke: ${stroke}`,
					].filter(Boolean);
					return `cell${args.length ? `(${args.join(', ')})` : ''}[${source ? `${direction}#par[${source}]` : ''}]`;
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
		const { cellBody } = cellStyle(this.renderer);
		return this.#tracks.cellRows.map((row, i) =>
			row.map(({ content }, j) => {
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

export class Grid extends GridLayout {
	constructor(
		renderer: Renderer,
		cells: readonly GridCell[],
		settings: GridSettings,
	) {
		super(renderer, cells, settings, 'grid');
	}
}

export class Table extends GridLayout {
	constructor(
		renderer: Renderer,
		cells: readonly TableCell[],
		settings: TableSettings,
	) {
		super(renderer, cells, settings, 'table');
	}
}
