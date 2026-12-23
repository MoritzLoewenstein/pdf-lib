import { LayoutFitError } from '../shared/layout-diagnostics.ts';
import { type Grid, Table } from '../shared/nodes.ts';
import {
	type GridSettings,
	gridGeometry,
	isEmptyCell,
	type GridTracks as Tracks,
} from '../shared/table.ts';
import type { BackgroundSettings } from '../shared/types.ts';
import { layoutGrid } from '../yoga/layout.ts';
import { CellLayout } from './Delta.ts';
import { backgroundPaint, Node } from './Node.ts';

type CellText = ReturnType<CellLayout['prepareCell']>;
type MeasuredRow = {
	cells: {
		background?: ReturnType<typeof backgroundPaint>;
		body?: CellText | Node;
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
		tracks: Tracks,
		{
			id,
			href,
			marginTop,
			marginBottom,
		}: Pick<GridSettings, 'id' | 'href' | 'marginTop' | 'marginBottom'>,
		width = 0,
		rows: MeasuredRow[] = [],
		endsPage = false,
	) {
		const { top, right, bottom, left } = tracks.padding;
		super({
			...tracks.background,
			id,
			href,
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
			Math.max(0, this.rows.length - 1) * this.tracks.rowGap +
			this.totalInsetY
		);
	}

	async render(x: number, y: number): Promise<void> {
		await this.prepareForRender();
		await super.render(x, y);
		const { renderer, tracks } = this;
		const gap = tracks.rowGap;
		x += tracks.padding.left;
		y += tracks.padding.top;
		const doc = renderer.doc;
		if (tracks.cellBackgrounds.size) {
			let rowTop = y;
			for (const row of this.rows) {
				for (const { background, left, width } of row.cells) {
					const pending = background?.(x + left, rowTop, width, row.height);
					if (pending) await pending;
				}
				rowTop += row.height + gap;
			}
		}
		if (tracks.cellBorderWidth) {
			const stroke = tracks.cellBorderWidth;
			const halfStroke = stroke / 2;
			doc.saveGraphicsState();
			doc.setDrawColor(0);
			doc.setLineWidth(stroke);
			doc.setLineCap('butt');
			// Match Typst: extend each segment to the outer edge of the crossing stroke.
			const rule = (left: number, right: number, y: number) =>
				doc.line(x + left - halfStroke, y, x + right + halfStroke, y);
			const borderedRows = this.rows.map(({ cells }) =>
				tracks.emptyCells === 'hide' ? cells.filter(({ body }) => body) : cells,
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
			for (const { body, left, inset } of row.cells) {
				if (!body) continue;
				const free = Math.max(
					0,
					row.height - inset.top - inset.bottom - body.height,
				);
				const rendered = body.render(
					x + left + inset.left,
					y + inset.top + alignment * free,
				);
				if (rendered) await rendered;
			}
			y += row.height + gap;
		}
	}
}

/** @internal */
export class GridLayout extends GridFragment {
	readonly #table: boolean;
	readonly #children: Node[];

	constructor(grid: Grid, tracks: Tracks, children: Node[]) {
		super(tracks, grid.settings);
		this.#table = grid instanceof Table;
		this.#children = children;
		for (const child of children) child.setParent(this);
	}
	get layoutChildren() {
		return this.#children;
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
		const bodies: (CellText | Node | undefined)[] = [];
		let layout: CellLayout | undefined;
		for (const [i, row] of cellRows.entries()) {
			for (const [j, { content, child }] of row.entries()) {
				if (child !== undefined) {
					const body = this.#children[child];
					body.settings.width = cellWidths[i][j];
					await body.prepareForRender();
					bodies.push(body);
					continue;
				}
				if (isEmptyCell(content)) {
					bodies.push(undefined);
					continue;
				}
				if (!layout) {
					layout = new CellLayout().attach(renderer);
					layout.warnings = this.warnings;
					await layout.prepareCellFonts(cells);
					await layout.prepareForRender();
				}
				bodies.push(
					layout.prepareCell(
						content,
						cellWidths[i][j],
						`${name} row ${i + 1}, cell ${j + 1} content exceeds its available width.`,
					),
				);
			}
		}
		const heights = bodies.map(
			(body, i) =>
				(body?.height ?? 0) + cells[i].inset.top + cells[i].inset.bottom,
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
		const backgrounds = new Map<
			BackgroundSettings,
			ReturnType<typeof backgroundPaint>
		>();
		for (const style of tracks.cellBackgrounds)
			backgrounds.set(style, backgroundPaint(renderer, style));
		let next = 0;
		const measured = cellRows.map((row, i) => {
			return {
				height: boxes[next].height,
				cells: row.map(({ inset, background }) => {
					const index = next++;
					const box = boxes[index];
					if (heights[index] > box.height + 0.01) {
						throw new LayoutFitError(
							`${name} row ${i + 1} content exceeds its track height.`,
						);
					}
					return {
						background: background && backgrounds.get(background),
						body: bodies[index],
						left: box.left,
						width: box.width,
						inset: {
							top: inset.top,
							bottom: inset.bottom,
							left: inset.left,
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
		const insetY = this.totalInsetY;
		const freshY = renderer.totalPageMargins + extraMargin + insetY;
		const gap = tracks.rowGap;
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
							tracks,
							{
								id: this.settings.id ?? undefined,
								href: this.settings.href,
								marginTop: fragments.length ? 0 : this.settings.marginTop,
							},
							this.width,
							chunk,
							true,
						).attach(renderer),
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
				tracks,
				{ href: this.settings.href, marginBottom: this.settings.marginBottom },
				this.width,
				chunk,
			).attach(renderer),
		];
	}
}
