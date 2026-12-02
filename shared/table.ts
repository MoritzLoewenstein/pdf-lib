import type { RichText } from './rich-text.ts';

/** A text or rich-text cell, independent of the PDF engine. */
export class TableCell {
	readonly content: RichText;
	constructor(content: RichText) {
		this.content = content;
	}
}

/** A row with one cell per column, in left-to-right order. */
export class TableRow {
	readonly cells: readonly TableCell[];
	constructor(cells: readonly TableCell[]) {
		this.cells = cells;
	}
}

export interface TableSettings {
	/** Width in design units for even columns. Defaults to the renderer's content width. */
	width?: number;
	/** Fixed column widths in design units. Omit `width` when providing these. */
	columnWidths?: readonly number[];
	/**
	 * Number of leading rows to repeat as column headers. Defaults to zero.
	 * Typst tags their cells as headers; jsPDF is untagged. Not for row headers.
	 */
	headerRows?: number;
	/** Inset on all sides of each cell, in design units. Defaults to 4. */
	cellPadding?: number;
}

export const tableStrokeWidth = 0.5;

export function tableLayout(
	rows: readonly TableRow[],
	settings: TableSettings,
	defaultWidth: number,
) {
	const columns = rows[0]?.cells.length;
	if (!columns || rows.some((row) => row.cells.length !== columns)) {
		throw new RangeError('Table rows must have the same nonzero cell count.');
	}
	const { headerRows = 0, cellPadding = 4 } = settings;
	if (
		!Number.isInteger(headerRows) ||
		headerRows < 0 ||
		headerRows > rows.length
	) {
		throw new RangeError(
			'Table headerRows must count leading rows in the table.',
		);
	}
	if (!Number.isFinite(cellPadding) || cellPadding < 0) {
		throw new RangeError('Table cellPadding must be finite and nonnegative.');
	}
	if (settings.columnWidths && settings.width !== undefined) {
		throw new RangeError('Set either Table width or columnWidths, not both.');
	}
	const columnWidths = settings.columnWidths
		? [...settings.columnWidths]
		: Array<number>(columns).fill((settings.width ?? defaultWidth) / columns);
	if (
		columnWidths.length !== columns ||
		columnWidths.some(
			(width) => !Number.isFinite(width) || width <= 2 * cellPadding,
		)
	) {
		throw new RangeError(
			'Give each table column a finite width greater than twice the cell padding.',
		);
	}
	const width = columnWidths.reduce((sum, columnWidth) => sum + columnWidth, 0);
	if (!Number.isFinite(width))
		throw new RangeError('Table width must be finite.');
	return { width, columnWidths, headerRows, cellPadding };
}
