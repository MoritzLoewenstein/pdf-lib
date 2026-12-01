import {
	type TableRow,
	type TableSettings,
	tableLayout,
	tableStrokeWidth,
} from '../shared/table.ts';
import { Node, Paragraph } from './nodes.ts';
import type { Renderer } from './renderer.ts';

export { TableCell, TableRow, type TableSettings } from '../shared/table.ts';

/**
 * A tagged native Typst table with an optional repeating column header.
 * Rows are unbreakable; size the cells and header to fit a page body, as
 * Typst may overflow the page when an unbreakable row is too tall.
 */
export class Table extends Node {
	readonly #layout: ReturnType<typeof tableLayout>;
	readonly #rows: readonly TableRow[];

	constructor(
		renderer: Renderer,
		rows: readonly TableRow[],
		settings: TableSettings = {},
	) {
		const layout = tableLayout(rows, settings, renderer.contentWidth);
		super(renderer, { width: layout.width });
		this.#layout = layout;
		this.#rows = rows;
	}

	get splittable(): boolean {
		return true;
	}

	protected async content(): Promise<string> {
		const { renderer } = this;
		const { columnWidths, cellPadding, headerRows } = this.#layout;
		const rows = await Promise.all(
			this.#rows.map((row) =>
				Promise.all(
					row.cells.map(async (cell, column) => {
						const text = new Paragraph(renderer, cell.content, {
							width: columnWidths[column] - 2 * cellPadding,
						});
						return `table.cell(breakable: false)[${await text.toTypst(false, true)}]`;
					}),
				),
			),
		);
		const columns = `(${columnWidths.map((width) => renderer.length(width)).join(', ')},)`;
		const header = headerRows
			? `table.header(repeat: true, ${rows.slice(0, headerRows).flat().join(',\n')}),\n`
			: '';
		return `#table(columns: ${columns}, align: top + left, inset: ${renderer.length(cellPadding)}, stroke: ${renderer.length(tableStrokeWidth)},\n${header}${rows.slice(headerRows).flat().join(',\n')}\n)`;
	}
}
