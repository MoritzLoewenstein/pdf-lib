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
 * Rows are unbreakable and must fit a fresh page with the repeated header.
 */
export class Table extends Node {
	#layout: ReturnType<typeof tableLayout>;
	readonly #rows: readonly TableRow[];
	readonly #tableSettings: TableSettings;

	constructor(
		renderer: Renderer,
		rows: readonly TableRow[],
		settings: TableSettings = {},
	) {
		const layout = tableLayout(rows, settings, renderer.contentWidth);
		super(renderer, { width: layout.width, maxWidth: settings.maxWidth });
		this.#layout = layout;
		this.#rows = rows;
		this.#tableSettings = { ...settings };
	}

	async prepareForRender() {
		this.#layout = tableLayout(
			this.#rows,
			this.#tableSettings,
			this.renderer.contentWidth,
		);
		this.settings.width = this.#layout.width;
	}

	get splittable(): boolean {
		return true;
	}

	async #nativeRows() {
		const { renderer } = this;
		const { columnWidths, cellPadding } = this.#layout;
		return Promise.all(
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
	}

	#table(rows: string[][], headerRows: number) {
		const { renderer } = this;
		const { columnWidths, cellPadding } = this.#layout;
		const columns = `(${columnWidths.map((width) => renderer.length(width)).join(', ')},)`;
		const header = headerRows
			? `table.header(repeat: true, ${rows.slice(0, headerRows).flat().join(',\n')}),\n`
			: '';
		return `#table(columns: ${columns}, align: top + left, inset: ${renderer.length(cellPadding)}, stroke: ${renderer.length(tableStrokeWidth)},\n${header}${rows.slice(headerRows).flat().join(',\n')}\n)`;
	}

	protected async content(): Promise<string> {
		return this.#table(await this.#nativeRows(), this.#layout.headerRows);
	}

	/** @internal Measure the smallest native table fragment containing each body row. */
	async fitFragments() {
		const rows = await this.#nativeRows();
		const count = this.#layout.headerRows;
		const header = rows.slice(0, count);
		return rows.length === count
			? [this.#table(header, count)]
			: rows.slice(count).map((row) => this.#table([...header, row], count));
	}
}
