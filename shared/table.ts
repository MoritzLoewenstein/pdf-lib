import { validateBackgroundImage } from './background.ts';
import { LayoutFitError } from './layout-diagnostics.ts';
import {
	boxValues,
	type Gap,
	gapValues,
	isPercentage,
	type Length,
	type Percentage,
	points,
	relativePoints,
} from './length.ts';
import { Node } from './nodes.ts';
import type { RichText } from './rich-text.ts';
import type { BackgroundSettings, PaddingSettings } from './types.ts';

export function isEmptyCell(content: RichText): boolean {
	const hasText = /[^ \t\n\r\f]/;
	return typeof content === 'string'
		? !hasText.test(content)
		: !content.some(({ text }) => hasText.test(text));
}

// Keep line normalization and automatic links on the rich-text path.
export function isPlainCell(content: RichText): content is string {
	return (
		typeof content === 'string' &&
		!isEmptyCell(content) &&
		!/[\t\r\n\u2028\u2029]|:\/\//.test(content)
	);
}

type CellStyle = PaddingSettings & BackgroundSettings;

export interface CellSettings extends CellStyle {
	/** Number of adjacent columns occupied by this cell. Defaults to one. */
	colSpan?: number;
}

/** Rich text or a layout node that stays together in one Grid or Table row. */
export class Cell {
	readonly content: RichText | Node;
	readonly colSpan: number;
	/** @internal */
	readonly style: CellStyle;
	constructor(
		content: RichText | Node,
		{ colSpan = 1, ...style }: CellSettings = {},
	) {
		this.content = content;
		this.colSpan = colSpan;
		this.style = style;
	}
}

export interface GridSettings extends PaddingSettings, BackgroundSettings {
	id?: string;
	href?: string;
	gridTemplateColumns: string | readonly (Length | `${number}fr`)[];
	gridTemplateRows?: string | readonly (Length | 'auto')[];
	width?: Length | Percentage;
	maxWidth?: Length | Percentage;
	/** Outside the node. Omitted at the start of a page. */
	marginTop?: Length | 'auto';
	/** Outside the node. Omitted at the end of a page. */
	marginBottom?: Length;
	/** Default spacing between tracks, overridden per axis by columnGap or rowGap. */
	gap?: Gap;
	columnGap?: Length;
	rowGap?: Length;
	/** Vertical content alignment inside each cell. Defaults to 'start'. */
	alignItems?: 'start' | 'center' | 'end';
	/** Default cell padding and backgrounds, plus one shared border width. */
	cell?: CellStyle & {
		/** Defaults to 0.5 pt for grids and tables, 0 for the built-in contents grid. */
		borderWidth?: Length;
	};
	/** Paint borders and backgrounds on empty cells ('show', the default), or omit them without changing layout. */
	emptyCells?: 'show' | 'hide';
}

export interface TableSettings extends GridSettings {
	/** Repeat this many leading rows. Typst also tags them as column headers. */
	headerRows?: number;
}

export interface CellDefaults {
	gridCell?: CellStyle;
	tableCell?: CellStyle;
}

function backgroundOf(
	settings: BackgroundSettings,
): BackgroundSettings | undefined {
	const { backgroundColor, backgroundImage } = settings;
	validateBackgroundImage(backgroundImage);
	if (backgroundColor == null && backgroundImage == null) return;
	return {
		backgroundColor,
		backgroundImage,
		backgroundSize: settings.backgroundSize,
		backgroundPosition: settings.backgroundPosition,
		backgroundPositionX: settings.backgroundPositionX,
		backgroundPositionY: settings.backgroundPositionY,
		backgroundRepeat: settings.backgroundRepeat,
	};
}

function length(value: number | string, name: string, positive = false) {
	const n = points(value);
	if (!Number.isFinite(n) || n < 0 || (positive && n === 0)) {
		throw new RangeError(
			`${name} must be a finite ${positive ? 'positive' : 'nonnegative'} length.`,
		);
	}
	return n;
}

function gridWidth(value: GridSettings['width'], name: string) {
	if (value === undefined) return;
	if (isPercentage(value)) {
		length(relativePoints(value, 100), name, true);
		return value;
	}
	return length(value, name, true);
}

function resolvePadding(
	settings: PaddingSettings,
	fallback = { top: 0, right: 0, bottom: 0, left: 0 },
	border = 0,
) {
	const [top, right, bottom, left] = boxValues(settings.padding, 'padding');
	return {
		top:
			length(settings.paddingTop ?? top ?? fallback.top, 'paddingTop') + border,
		right:
			length(settings.paddingRight ?? right ?? fallback.right, 'paddingRight') +
			border,
		bottom:
			length(
				settings.paddingBottom ?? bottom ?? fallback.bottom,
				'paddingBottom',
			) + border,
		left:
			length(settings.paddingLeft ?? left ?? fallback.left, 'paddingLeft') +
			border,
	};
}

function tracksOf(value: string | readonly (number | string)[]) {
	return typeof value === 'string' ? value.trim().split(/\s+/) : value;
}

export function gridTracks(
	cells: readonly Cell[],
	settings: TableSettings,
	table: boolean,
) {
	const source = tracksOf(settings.gridTemplateColumns);
	const incompleteRow =
		'Provide gridTemplateColumns and a nonzero number of complete rows.';
	if (!source?.length || !cells.length) throw new RangeError(incompleteRow);
	const cellRows: Cell[][] = [];
	let occupied = 0;
	let row: Cell[] = [];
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
	const rowTracks =
		settings.gridTemplateRows === undefined
			? Array<'auto'>(rowCount).fill('auto')
			: tracksOf(settings.gridTemplateRows);
	if (rowTracks.length !== rowCount) {
		throw new RangeError('gridTemplateRows must contain one track per row.');
	}
	let fractionSum = 0;
	const columns = source.map((track) => {
		if (typeof track !== 'string' || !track.endsWith('fr'))
			return length(track, 'Column track', true);
		const fr = points(`${track.slice(0, -2)}pt`);
		if (!Number.isFinite(fr) || fr <= 0)
			throw new RangeError('Column fractions must be finite and positive.');
		fractionSum += fr;
		return { fr };
	});
	if (!Number.isFinite(fractionSum) || (fractionSum > 0 && fractionSum < 1)) {
		throw new RangeError('Column fractions must add up to at least 1fr.');
	}
	const rows = rowTracks.map((track) =>
		track === 'auto' ? track : length(track, 'Row track', true),
	);
	const cellBorderWidth = length(
		settings.cell?.borderWidth ?? 0.5,
		'cell.borderWidth',
	);
	const [rowGap, columnGap] = gapValues(settings.gap);
	const tracks = {
		background: backgroundOf(settings),
		columns,
		rows,
		headerRows,
		alignItems,
		emptyCells,
		fractionSum,
		width: gridWidth(settings.width, 'width'),
		maxWidth: gridWidth(settings.maxWidth, 'maxWidth'),
		columnGap: length(settings.columnGap ?? columnGap, 'columnGap'),
		rowGap: length(settings.rowGap ?? rowGap, 'rowGap'),
		padding: resolvePadding(settings),
		cellBorderWidth,
	};
	return (defaults: CellDefaults) => {
		const renderer = table ? defaults.tableCell : defaults.gridCell;
		const rendererPadding = resolvePadding(renderer ?? {}, {
			top: 4,
			right: 4,
			bottom: 4,
			left: 4,
		});
		const cellPadding = resolvePadding(settings.cell ?? {}, rendererPadding);
		const defaultStyle =
			renderer || settings.cell ? { ...renderer, ...settings.cell } : undefined;
		const defaultBackground = defaultStyle && backgroundOf(defaultStyle);
		const cellBackgrounds = new Set<BackgroundSettings>();
		const children: Node[] = [];
		const resolved = cellRows.map((row) =>
			row.map(({ content, colSpan, style }) => {
				const inset = resolvePadding(style, cellPadding, cellBorderWidth);
				let background = defaultBackground;
				if (
					emptyCells === 'hide' &&
					!(content instanceof Node) &&
					isEmptyCell(content)
				)
					background = undefined;
				else if (Object.keys(style).some((key) => key.startsWith('background')))
					background = backgroundOf({ ...defaultStyle, ...style });
				if (background) cellBackgrounds.add(background);
				if (!(content instanceof Node))
					return { content, colSpan, inset, background };
				const child = children.length;
				children.push(content);
				return { content: '', child, colSpan, inset, background };
			}),
		);
		return { ...tracks, cellRows: resolved, cellBackgrounds, children };
	};
}

export type GridTracks = ReturnType<ReturnType<typeof gridTracks>>;

export function gridGeometry(tracks: GridTracks, available: number) {
	const { columns, cellRows, columnGap, fractionSum, padding } = tracks;
	const insetX = padding.left + padding.right;
	const resolveWidth = (value: typeof tracks.width) =>
		relativePoints(value ?? available, available);
	const budget =
		Math.min(
			available,
			resolveWidth(tracks.width),
			resolveWidth(tracks.maxWidth),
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
			row.some((width, j) => {
				const { content, child } = cellRows[i][j];
				return (
					width < 0 ||
					(width === 0 && (child !== undefined || !isEmptyCell(content)))
				);
			}),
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
