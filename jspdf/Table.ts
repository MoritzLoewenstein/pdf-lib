import { LayoutFitError } from '../shared/layout-diagnostics.ts';
import { pointSettings } from '../shared/length.ts';
import {
	type TableRow,
	type TableSettings,
	tableLayout,
	tableStrokeWidth,
} from '../shared/table.ts';
import { Paragraph } from './Delta.ts';
import { Node } from './Node.ts';
import type { Renderer } from './Renderer.ts';

export { TableCell, TableRow, type TableSettings } from '../shared/table.ts';

type MeasuredRow = { cells: Paragraph[]; height: number };
type TableLayout = ReturnType<typeof tableLayout>;

class TableFragment extends Node {
	protected layout: TableLayout;
	protected rows: MeasuredRow[];

	constructor(
		renderer: Renderer,
		layout: TableLayout,
		rows: MeasuredRow[] = [],
		endsPage = false,
	) {
		super(renderer, {
			width: layout.width,
		});
		this.endsPage = endsPage;
		this.layout = layout;
		this.rows = rows;
	}

	get height(): number {
		return this.rows.reduce((sum, row) => sum + row.height, 0);
	}

	async render(x: number, y: number): Promise<void> {
		await this.prepareForRender();
		await super.render(x, y);
		const { renderer, layout } = this;
		const widths = layout.columnWidths.map((width) =>
			renderer.toPDFUnit(width),
		);
		const padding = renderer.toPDFUnit(layout.cellPadding);
		const doc = renderer.doc;
		doc.saveGraphicsState();
		doc.setDrawColor(0);
		doc.setLineWidth(renderer.toPDFUnit(tableStrokeWidth));
		const bottom = y + this.height;
		let columnX = x;
		for (const width of [0, ...widths]) {
			columnX += width;
			doc.line(columnX, y, columnX, bottom);
		}
		const right = x + renderer.toPDFUnit(layout.width);
		let rowY = y;
		doc.line(x, rowY, right, rowY);
		for (const row of this.rows) {
			rowY += row.height;
			doc.line(x, rowY, right, rowY);
		}
		doc.restoreGraphicsState();

		rowY = y;
		for (const row of this.rows) {
			let cellX = x;
			for (const [index, cell] of row.cells.entries()) {
				await cell.render(cellX + padding, rowY + padding);
				cellX += widths[index];
			}
			rowY += row.height;
		}
	}
}

/**
 * A table that repeats its leading header and breaks only between rows.
 * Automatic pagination rejects a header or a body row plus its header that
 * cannot fit in a fresh page's body. jsPDF paints the grid and text in row
 * order but does not emit PDF accessibility tags for the table or its cells.
 */
export class Table extends TableFragment {
	readonly #sourceRows: readonly TableRow[];
	readonly #tableSettings: TableSettings;

	constructor(
		renderer: Renderer,
		rows: readonly TableRow[],
		settings: TableSettings = {},
	) {
		super(renderer, tableLayout(rows, settings, renderer.contentWidth));
		this.#sourceRows = rows;
		this.#tableSettings = { ...settings };
		this.settings.maxWidth = pointSettings(settings, 'maxWidth').maxWidth;
	}

	get splittable(): boolean {
		return true;
	}

	get isSplittable(): boolean {
		return true;
	}

	async prepareForRender(): Promise<void> {
		const { renderer } = this;
		const layout = tableLayout(
			this.#sourceRows,
			this.#tableSettings,
			renderer.contentWidth,
		);
		if (this.rows.length && layout.width === this.layout.width) return;
		this.layout = layout;
		this.settings.width = layout.width;
		const padding = renderer.toPDFUnit(layout.cellPadding);
		this.rows = await Promise.all(
			this.#sourceRows.map(async (row) => {
				const cells = row.cells.map(
					(cell, index) =>
						new Paragraph(renderer, cell.content, {
							width: layout.columnWidths[index] - 2 * layout.cellPadding,
						}),
				);
				await Promise.all(cells.map((cell) => cell.prepareForRender()));
				const height = cells.reduce(
					(max, cell) => Math.max(max, cell.height),
					0,
				);
				return { cells, height: height + 2 * padding };
			}),
		);
	}

	split(startingY: number, extraMargin = 0): Node[] {
		const pageHeight = this.renderer.doc.internal.pageSize.height;
		const freshY = this.renderer.totalPageMargins + extraMargin;
		if (startingY + this.height <= pageHeight) return [this];
		const { headerRows } = this.layout;
		const header = this.rows.slice(0, headerRows);
		const headerHeight = header.reduce((sum, row) => sum + row.height, 0);
		if (freshY + headerHeight > pageHeight) {
			throw new LayoutFitError('Table header does not fit in a page body.');
		}
		if (headerRows === this.rows.length) return [this];

		const fragments: Node[] = [];
		let chunk = [...header];
		let y = startingY + headerHeight;
		for (let i = headerRows; i < this.rows.length; i++) {
			const row = this.rows[i];
			if (y + row.height > pageHeight) {
				if (freshY + headerHeight + row.height > pageHeight) {
					throw new LayoutFitError(
						`Table row ${i + 1} and its header do not fit in a page body.`,
					);
				}
				// A header is never emitted on its own while body rows remain.
				if (chunk.length > headerRows) {
					fragments.push(
						new TableFragment(this.renderer, this.layout, chunk, true),
					);
					chunk = [...header];
				}
				y = freshY + headerHeight;
			}
			chunk.push(row);
			y += row.height;
		}
		if (!fragments.length) return [this];
		fragments.push(new TableFragment(this.renderer, this.layout, chunk));
		return fragments;
	}
}
