import { LayoutFitError } from '../shared/layout-diagnostics.ts';
import {
	type GridCell,
	type GridSettings,
	gridGeometry,
	gridTracks,
	isEmptyCell,
	type TableCell,
	type TableSettings,
} from '../shared/table.ts';
import { layoutGrid } from '../yoga/layout.ts';
import { Paragraph } from './Delta.ts';
import { Node } from './Node.ts';
import type { Renderer } from './Renderer.ts';

export {
	GridCell,
	type GridCellSettings,
	type GridSettings,
	TableCell,
	type TableSettings,
} from '../shared/table.ts';

type Tracks = ReturnType<typeof gridTracks>;
type MeasuredRow = {
	cells: {
		text?: Paragraph;
		left: number;
		width: number;
		inset: Pick<Tracks['padding'], 'top' | 'bottom' | 'left'>;
	}[];
	height: number;
};

class GridFragment extends Node {
	protected readonly tracks: Tracks;
	protected rows: MeasuredRow[];

	constructor(
		renderer: Renderer,
		tracks: Tracks,
		{
			marginTop,
			marginBottom,
		}: Pick<GridSettings, 'marginTop' | 'marginBottom'>,
		width = 0,
		rows: MeasuredRow[] = [],
		endsPage = false,
	) {
		const { top, right, bottom, left } = tracks.padding;
		super(renderer, {
			width,
			marginTop,
			marginBottom,
			paddingTop: top,
			paddingRight: right,
			paddingBottom: bottom,
			paddingLeft: left,
		});
		this.tracks = tracks;
		this.rows = rows;
		this.endsPage = endsPage;
	}

	get height(): number {
		return (
			this.rows.reduce((sum, row) => sum + row.height, 0) +
			Math.max(0, this.rows.length - 1) *
				this.renderer.toPDFUnit(this.tracks.rowGap) +
			this.renderer.toPDFUnit(this.totalInsetY)
		);
	}

	async render(x: number, y: number): Promise<void> {
		await this.prepareForRender();
		await super.render(x, y);
		const { renderer, tracks } = this;
		const gap = renderer.toPDFUnit(tracks.rowGap);
		x += renderer.toPDFUnit(tracks.padding.left);
		y += renderer.toPDFUnit(tracks.padding.top);
		const doc = renderer.doc;
		if (tracks.cellBorderWidth) {
			const stroke = renderer.toPDFUnit(tracks.cellBorderWidth);
			const halfStroke = stroke / 2;
			doc.saveGraphicsState();
			doc.setDrawColor(0);
			doc.setLineWidth(stroke);
			doc.setLineCap('butt');
			// Match Typst: extend each segment to the outer edge of the crossing stroke.
			const rule = (left: number, right: number, y: number) =>
				doc.line(x + left - halfStroke, y, x + right + halfStroke, y);
			const borderedRows = this.rows.map(({ cells }) =>
				tracks.emptyCells === 'hide' ? cells.filter(({ text }) => text) : cells,
			);
			const horizontal = (
				at: number,
				cells: MeasuredRow['cells'],
				next?: MeasuredRow['cells'],
			) => {
				// With no row gap, either adjacent row may span a column gutter.
				const segments = next
					? [...cells, ...next].sort((a, b) => a.left - b.left)
					: cells;
				if (!segments.length) return;
				let left = segments[0].left;
				let right = left + segments[0].width;
				for (const cell of segments.slice(1)) {
					if (cell.left > right + (tracks.columnGap ? 0 : 0.0001)) {
						rule(left, right, at);
						left = cell.left;
						right = cell.left + cell.width;
					} else {
						right = Math.max(right, cell.left + cell.width);
					}
				}
				rule(left, right, at);
			};
			let top = y;
			for (const [rowIndex, row] of this.rows.entries()) {
				const bottom = top + row.height;
				const cells = borderedRows[rowIndex];
				let previousRight = -Infinity;
				for (const cell of cells) {
					const left = x + cell.left;
					const right = left + cell.width;
					if (tracks.columnGap || Math.abs(left - previousRight) > 0.0001)
						doc.line(left, top - halfStroke, left, bottom + halfStroke);
					doc.line(right, top - halfStroke, right, bottom + halfStroke);
					previousRight = right;
				}
				if (!rowIndex || gap) horizontal(top, cells);
				horizontal(bottom, cells, gap ? undefined : borderedRows[rowIndex + 1]);
				top = bottom + gap;
			}
			doc.restoreGraphicsState();
		}
		const alignment = { start: 0, center: 0.5, end: 1 }[tracks.alignItems];
		for (const row of this.rows) {
			for (const { text, left, inset } of row.cells) {
				if (!text) continue;
				const free = Math.max(
					0,
					row.height - inset.top - inset.bottom - text.height,
				);
				await text.render(
					x + left + inset.left,
					y + inset.top + alignment * free,
				);
			}
			y += row.height + gap;
		}
	}
}

/** @internal */
export class GridLayout extends GridFragment {
	readonly #table: boolean;

	constructor(
		renderer: Renderer,
		cells: readonly GridCell[],
		settings: TableSettings,
		table: boolean,
	) {
		super(
			renderer,
			gridTracks(
				cells,
				settings,
				table,
				table ? renderer.tableCell : renderer.gridCell,
			),
			settings,
		);
		this.#table = table;
	}
	get splittable(): boolean {
		return true;
	}
	get isSplittable(): boolean {
		return true;
	}
	async prepareForRender(): Promise<void> {
		const { renderer, tracks } = this;
		const { columns, rows, cellRows, columnGap, rowGap } = tracks;
		const { width, trackWidth, cellWidths } = gridGeometry(
			tracks,
			this.parent?.innerWidth ?? renderer.contentWidth,
		);
		if (this.rows.length && this.settings.width === width) return;
		const cells = cellRows.flat();
		const name = this.#table ? 'Table' : 'Grid';
		const texts = await Promise.all(
			cellRows.flatMap((row, i) =>
				row.map(async ({ content }, j) => {
					if (isEmptyCell(content)) return;
					const text = new Paragraph(renderer, content, {
						width: cellWidths[i][j],
					});
					await text.prepareForRender(
						`${name} row ${i + 1}, cell ${j + 1} content exceeds its available width.`,
					);
					return text;
				}),
			),
		);
		const heights = texts.map(
			(text, i) =>
				renderer.fromPDFUnit(text?.height ?? 0) +
				cells[i].inset.top +
				cells[i].inset.bottom,
		);
		// Include the resolved vertical insets in the heights passed to Yoga.
		const boxes = layoutGrid(
			trackWidth,
			columns,
			rows,
			columnGap,
			rowGap,
			cells.map(({ colSpan }, i) => ({ height: heights[i], colSpan })),
		);
		let next = 0;
		const measured = cellRows.map((row, i) => {
			return {
				height: renderer.toPDFUnit(boxes[next].height),
				cells: row.map(({ inset }) => {
					const index = next++;
					const box = boxes[index];
					if (heights[index] > box.height + 0.01) {
						throw new LayoutFitError(
							`${name} row ${i + 1} content exceeds its track height.`,
						);
					}
					return {
						text: texts[index],
						left: renderer.toPDFUnit(box.left),
						width: renderer.toPDFUnit(box.width),
						inset: {
							top: renderer.toPDFUnit(inset.top),
							bottom: renderer.toPDFUnit(inset.bottom),
							left: renderer.toPDFUnit(inset.left),
						},
					};
				}),
			};
		});
		this.settings.width = width;
		this.rows = measured;
	}

	split(startingY: number, extraMargin = 0): Node[] {
		const { renderer, tracks } = this;
		const pageHeight = renderer.doc.internal.pageSize.height;
		if (startingY + this.height <= pageHeight) return [this];
		const insetY = renderer.toPDFUnit(this.totalInsetY);
		const freshY = renderer.totalPageMargins + extraMargin + insetY;
		const gap = renderer.toPDFUnit(tracks.rowGap);
		const { headerRows } = tracks;
		const header = this.rows.slice(0, headerRows);
		const headerHeight =
			header.reduce((sum, row) => sum + row.height, 0) +
			Math.max(0, headerRows - 1) * gap;
		if (freshY + headerHeight > pageHeight)
			throw new LayoutFitError('Table header does not fit in a page body.');
		if (headerRows === this.rows.length) return [this];

		const fragments: Node[] = [];
		let chunk = [...header];
		let y = startingY + headerHeight + insetY;
		for (let i = headerRows; i < this.rows.length; i++) {
			const row = this.rows[i];
			if (y + (chunk.length ? gap : 0) + row.height > pageHeight) {
				if (
					freshY + headerHeight + (headerRows ? gap : 0) + row.height >
					pageHeight
				) {
					throw new LayoutFitError(
						`${this.#table ? 'Table' : 'Grid'} row ${i + 1}${headerRows ? ' and its header' : ''} do not fit in a page body.`,
					);
				}
				if (chunk.length > headerRows) {
					fragments.push(
						new GridFragment(
							renderer,
							tracks,
							{ marginTop: fragments.length ? 0 : this.settings.marginTop },
							this.width,
							chunk,
							true,
						),
					);
					chunk = [...header];
				}
				y = freshY + headerHeight;
			}
			y += (chunk.length ? gap : 0) + row.height;
			chunk.push(row);
		}
		if (!fragments.length) return [this];
		return [
			...fragments,
			new GridFragment(
				renderer,
				tracks,
				{ marginBottom: this.settings.marginBottom },
				this.width,
				chunk,
			),
		];
	}
}

export class Grid extends GridLayout {
	constructor(
		renderer: Renderer,
		cells: readonly GridCell[],
		settings: GridSettings,
	) {
		super(renderer, cells, settings, false);
	}
}

export class Table extends GridLayout {
	constructor(
		renderer: Renderer,
		cells: readonly TableCell[],
		settings: TableSettings,
	) {
		super(renderer, cells, settings, true);
	}
}
