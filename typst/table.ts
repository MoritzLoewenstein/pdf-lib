import {
	type GridCell,
	type GridSettings,
	gridGeometry,
	gridTracks,
	isEmptyCell,
	type TableCell,
	type TableSettings,
} from '../shared/table.ts';
import { Node, Paragraph } from './nodes.ts';
import type { Renderer } from './renderer.ts';

export {
	GridCell,
	type GridCellSettings,
	type GridSettings,
	TableCell,
	type TableSettings,
} from '../shared/table.ts';

class CellParagraph extends Paragraph {
	content() {
		return super.content();
	}
}

type NativeCell = {
	source: string;
	colSpan: number;
	inset: ReturnType<typeof gridTracks>['padding'];
};

/** @internal Shared native rendering and preflight for Grid and Table. */
export class GridLayout extends Node {
	readonly #tracks: ReturnType<typeof gridTracks>;
	readonly #element: 'table' | 'grid';
	#cellWidths: number[][];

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
	}

	get splittable(): boolean {
		return true;
	}

	async toTypst(...args: Parameters<Node['toTypst']>) {
		return `#align(left)[${await super.toTypst(...args)}]`;
	}

	async #nativeRows() {
		const { renderer } = this;
		return Promise.all(
			this.#tracks.cellRows.map((row) =>
				Promise.all(
					row.map(async ({ content, colSpan, inset }) => ({
						colSpan,
						inset,
						source: isEmptyCell(content)
							? ''
							: `#set text(dir: auto)\n${await new CellParagraph(renderer, content).content()}`,
					})),
				),
			),
		);
	}

	#native(
		cells: NativeCell[][],
		rows: (number | 'auto')[],
		headerRows: number,
	) {
		const { renderer } = this;
		const {
			columns,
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
		const rowSpec = rows.map((row) =>
			row === 'auto' ? row : renderer.length(row),
		);
		const stroke = cellBorderWidth ? renderer.length(cellBorderWidth) : 'none';
		const perCellStroke = emptyCells === 'hide' && cellBorderWidth > 0;
		const cellSpec = (rows: NativeCell[][]) =>
			rows
				.flat()
				.map(({ source, colSpan, inset }) => {
					const sides = Object.entries(inset)
						.map(([side, value]) => `${side}: ${renderer.length(value)}`)
						.join(', ');
					return `${this.#element}.cell(breakable: false, colspan: ${colSpan}, inset: (${sides})${perCellStroke && source ? `, stroke: ${stroke}` : ''})[${source}]`;
				})
				.join(',\n');
		const header = headerRows
			? `table.header(repeat: true, ${cellSpec(cells.slice(0, headerRows))}),\n`
			: '';
		return `#[#set text(dir: ltr)\n#${this.#element}(columns: (${columnSpec.join(', ')},), rows: (${rowSpec.join(', ')},), column-gutter: ${renderer.length(columnGap)}, row-gutter: ${renderer.length(rowGap)}, align: ${align} + left, stroke: ${perCellStroke ? 'none' : stroke},\n${header}${cellSpec(cells.slice(headerRows))}\n)]`;
	}

	protected async content(): Promise<string> {
		return this.#native(
			await this.#nativeRows(),
			this.#tracks.rows,
			this.#tracks.headerRows,
		);
	}

	/** Check cell widths, indivisible fragments, and the content height of fixed rows. */
	async fitProbes(breakable: boolean) {
		const cells = await this.#nativeRows();
		const { rows, headerRows } = this.#tracks;
		const name = this.#element === 'table' ? 'Table' : 'Grid';
		const probes: {
			measure: string;
			limit?: number;
			code: 'horizontal-overflow' | 'vertical-overflow';
			message: string;
		}[] = [];
		const height = (
			cells: NativeCell[][],
			rows: (number | 'auto')[],
			headers: number,
		) =>
			`measure(block(width: ${this.renderer.length(this.innerWidth)})[${this.#native(cells, rows, headers)}]).height / 1mm`;
		const outerHeight = this.renderer.toPDFUnit(this.totalInsetY);
		for (const [i, row] of cells.entries()) {
			for (const [j, { source }] of row.entries()) {
				if (!source) continue;
				const width = this.#cellWidths[i][j];
				// Typst clamps an overfull line's measured width to the region.
				// A slightly wider probe reveals it without rejecting ordinary wraps.
				probes.push({
					measure: `measure([${source}], width: ${this.renderer.length(width + 0.05)}).width / 1mm`,
					limit: this.renderer.toPDFUnit(width),
					code: 'horizontal-overflow',
					message: `${name} row ${i + 1}, cell ${j + 1} content exceeds its available width.`,
				});
			}
		}
		if (breakable) {
			const header = cells.slice(0, headerRows);
			const headerTracks = rows.slice(0, headerRows);
			if (rows.length === headerRows) {
				probes.push({
					measure: `${height(header, headerTracks, headerRows)} + ${outerHeight}`,
					code: 'vertical-overflow',
					message: 'Table header does not fit in a fresh page body.',
				});
			}
			for (let i = headerRows; i < rows.length; i++) {
				probes.push({
					measure: `${height(
						[...header, cells[i]],
						[...headerTracks, rows[i]],
						headerRows,
					)} + ${outerHeight}`,
					code: 'vertical-overflow',
					message: `${name} row ${i + 1}${headerRows ? ' and its repeated header' : ''} do not fit in a fresh page body.`,
				});
			}
		}
		for (const [i, row] of rows.entries()) {
			if (row === 'auto') continue;
			probes.push({
				measure: height([cells[i]], ['auto'], 0),
				limit: this.renderer.toPDFUnit(row),
				code: 'vertical-overflow',
				message: `${name} row ${i + 1} content exceeds its track height.`,
			});
		}
		return probes;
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
