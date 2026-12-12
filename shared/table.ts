import { LayoutFitError } from './layout-diagnostics.ts';
import { type Length, points } from './length.ts';
import type { RichText } from './rich-text.ts';
import type { PaddingSettings } from './types.ts';

export function isEmptyCell(content: RichText): boolean {
	const hasText = /[^ \t\n\r\f]/;
	return typeof content === 'string'
		? !hasText.test(content)
		: !content.some(({ text }) => hasText.test(text));
}

export interface GridCellSettings extends PaddingSettings {
	/** Number of adjacent columns occupied by this cell. Defaults to one. */
	colSpan?: number;
}

export class GridCell {
	readonly content: RichText;
	readonly colSpan: number;
	/** @internal */
	readonly padding: PaddingSettings;
	constructor(
		content: RichText,
		{ colSpan = 1, ...padding }: GridCellSettings = {},
	) {
		this.content = content;
		this.colSpan = colSpan;
		this.padding = padding;
	}
}

export class TableCell extends GridCell {}

export interface GridSettings extends PaddingSettings {
	gridTemplateColumns: readonly (Length | `${number}fr`)[];
	gridTemplateRows?: readonly (Length | 'auto')[];
	width?: Length;
	maxWidth?: Length;
	/** Outside the node. Omitted at the start of a page. */
	marginTop?: Length | 'auto';
	/** Outside the node. Omitted at the end of a page. */
	marginBottom?: Length;
	/** Default spacing between tracks, overridden per axis by columnGap or rowGap. */
	gap?: Length;
	columnGap?: Length;
	rowGap?: Length;
	/** Vertical content alignment inside each cell. Defaults to 'start'. */
	alignItems?: 'start' | 'center' | 'end';
	/** Default padding for this node's cells, overriding renderer defaults. */
	cell?: PaddingSettings;
	cellBorderWidth?: Length;
	/** Paint borders on empty cells ('show', the default), or omit them without changing layout. */
	emptyCells?: 'show' | 'hide';
}

export interface TableSettings extends GridSettings {
	/** Repeat this many leading rows. Typst also tags them as column headers. */
	headerRows?: number;
}

export interface CellDefaults {
	gridCell?: PaddingSettings;
	tableCell?: PaddingSettings;
}

function length(value: Length, name: string, positive = false) {
	const n = points(value);
	if (!Number.isFinite(n) || n < 0 || (positive && n === 0)) {
		throw new RangeError(
			`${name} must be a finite ${positive ? 'positive' : 'nonnegative'} length.`,
		);
	}
	return n;
}

function resolvePadding(
	settings: PaddingSettings,
	local?: PaddingSettings,
	renderer?: PaddingSettings,
	fallback = 0,
	border = 0,
) {
	const side = (key: Exclude<keyof PaddingSettings, 'padding'>) =>
		length(
			settings[key] ??
				settings.padding ??
				local?.[key] ??
				local?.padding ??
				renderer?.[key] ??
				renderer?.padding ??
				fallback,
			key,
		) + border;
	return {
		top: side('paddingTop'),
		right: side('paddingRight'),
		bottom: side('paddingBottom'),
		left: side('paddingLeft'),
	};
}

export function gridTracks(
	cells: readonly GridCell[],
	settings: TableSettings,
	table: boolean,
) {
	const source = settings.gridTemplateColumns;
	const incompleteRow =
		'Provide gridTemplateColumns and a nonzero number of complete rows.';
	if (!source?.length || !cells.length) throw new RangeError(incompleteRow);
	const cellRows: GridCell[][] = [];
	let occupied = 0;
	let row: GridCell[] = [];
	for (const cell of cells) {
		const { colSpan } = cell;
		if (!Number.isSafeInteger(colSpan) || colSpan < 1) {
			throw new RangeError('Cell colSpan must be a positive integer.');
		}
		occupied += colSpan;
		if (occupied > source.length) {
			throw new RangeError(
				'Cell colSpan crosses a row boundary. Provide complete rows.',
			);
		}
		row.push(cell);
		if (occupied === source.length) {
			cellRows.push(row);
			row = [];
			occupied = 0;
		}
	}
	if (occupied) throw new RangeError(incompleteRow);
	const rowCount = cellRows.length;
	const {
		headerRows = 0,
		alignItems = 'start',
		emptyCells = 'show',
	} = settings;
	if (emptyCells !== 'show' && emptyCells !== 'hide')
		throw new RangeError("emptyCells must be 'show' or 'hide'.");
	if (
		alignItems !== 'start' &&
		alignItems !== 'center' &&
		alignItems !== 'end'
	) {
		throw new RangeError("alignItems must be 'start', 'center', or 'end'.");
	}
	if (!table && 'headerRows' in settings)
		throw new RangeError('Grid does not support headerRows.');
	if (
		!Number.isInteger(headerRows) ||
		headerRows < 0 ||
		headerRows > rowCount
	) {
		throw new RangeError(
			'Table headerRows must count leading rows in the table.',
		);
	}
	if (
		settings.gridTemplateRows &&
		settings.gridTemplateRows.length !== rowCount
	) {
		throw new RangeError('gridTemplateRows must contain one track per row.');
	}
	let fractionSum = 0;
	const columns = source.map((track) => {
		if (typeof track !== 'string' || !track.endsWith('fr'))
			return length(track as Length, 'Column track', true);
		const fr = points(`${track.slice(0, -2)}pt`);
		if (!Number.isFinite(fr) || fr <= 0)
			throw new RangeError('Column fractions must be finite and positive.');
		fractionSum += fr;
		return { fr };
	});
	if (!Number.isFinite(fractionSum) || (fractionSum > 0 && fractionSum < 1)) {
		throw new RangeError('Column fractions must add up to at least 1fr.');
	}
	const rows = (
		settings.gridTemplateRows ?? Array<'auto'>(rowCount).fill('auto')
	).map((track) =>
		track === 'auto' ? track : length(track, 'Row track', true),
	);
	const cellBorderWidth = length(
		settings.cellBorderWidth ?? 0.5,
		'cellBorderWidth',
	);
	const local = settings.cell;
	const resolveCells = (defaults?: PaddingSettings) =>
		cellRows.map((row) =>
			row.map(({ content, colSpan, padding }) => ({
				content,
				colSpan,
				inset: resolvePadding(padding, local, defaults, 4, cellBorderWidth),
			})),
		);
	return {
		columns,
		rows,
		cellRows: [] as ReturnType<typeof resolveCells>,
		resolveCells(renderer: CellDefaults) {
			this.cellRows = resolveCells(
				table ? renderer.tableCell : renderer.gridCell,
			);
		},
		headerRows,
		alignItems,
		emptyCells,
		fractionSum,
		width:
			settings.width === undefined
				? undefined
				: length(settings.width, 'width', true),
		maxWidth:
			settings.maxWidth === undefined
				? undefined
				: length(settings.maxWidth, 'maxWidth', true),
		columnGap: length(settings.columnGap ?? settings.gap ?? 0, 'columnGap'),
		rowGap: length(settings.rowGap ?? settings.gap ?? 0, 'rowGap'),
		padding: resolvePadding(settings),
		cellBorderWidth,
	};
}

export function gridGeometry(
	tracks: ReturnType<typeof gridTracks>,
	available: number,
) {
	const { columns, cellRows, columnGap, fractionSum, padding } = tracks;
	const insetX = padding.left + padding.right;
	const budget =
		Math.min(
			available,
			tracks.width ?? available,
			tracks.maxWidth ?? available,
		) - insetX;
	const fixed = columns.reduce<number>(
		(sum, col) => sum + (typeof col === 'number' ? col : 0),
		columnGap * (columns.length - 1),
	);
	const widths = columns.map((col) =>
		typeof col === 'number' ? col : (budget - fixed) * (col.fr / fractionSum),
	);
	const cellWidths = cellRows.map((row) => {
		let column = 0;
		return row.map(({ colSpan, inset }) => {
			let width = (colSpan - 1) * columnGap;
			for (let i = 0; i < colSpan; i++) width += widths[column++];
			return width - inset.left - inset.right;
		});
	});
	if (
		(fractionSum ? fixed >= budget : fixed > budget) ||
		cellWidths.some((row, i) =>
			row.some(
				(width, j) =>
					width < 0 || (width === 0 && !isEmptyCell(cellRows[i][j].content)),
			),
		)
	) {
		throw new LayoutFitError(
			'Grid columns, cell padding, and borders do not fit in the available width.',
			'horizontal-overflow',
		);
	}
	const trackWidth = fractionSum ? budget : fixed;
	return { width: trackWidth + insetX, trackWidth, cellWidths };
}
