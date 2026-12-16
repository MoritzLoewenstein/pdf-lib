import type { Diagnostic } from '../shared/layout-diagnostics.ts';
import { richTextSettings } from '../shared/node-settings.ts';
import { type Grid, Table } from '../shared/nodes.ts';
import { paragraphBlock, type RichText } from '../shared/rich-text.ts';
import { type GridTracks, gridGeometry, isEmptyCell } from '../shared/table.ts';
import { paragraphStyle, quoted } from './delta-to-typst.ts';
import type { TypstDocument as Renderer } from './document.ts';
import { Column, Node, Row, Text, typstInset } from './nodes.ts';

// Keep line normalization and automatic links on the rich-text path.
export function plainLabel(content: RichText): content is string {
	return (
		typeof content === 'string' &&
		!isEmptyCell(content) &&
		!/[\r\n\u2028\u2029]|:\/\//.test(content)
	);
}

export function cellStyle(renderer: Renderer, warnings?: Diagnostic[]) {
	const { runs, wrap } = paragraphStyle(
		{
			...richTextSettings({ fontSize: renderer.fontSize }),
			lineHeight: renderer.lineHeight,
			...renderer.paragraphFont(),
			language: renderer.language,
			autoLinkBehavior: renderer.autoLinkBehavior,
		},
		(face) => renderer.fontFamily(undefined, face, warnings),
	);
	return {
		wrap,
		cellBody: (content: RichText) =>
			isEmptyCell(content) ? '' : runs(paragraphBlock(content)).body,
	};
}

// Only sum definite boxes and single-line stacks already measured by Typst.
function stackHeight(body: Node, width: number) {
	const [column] = body.layoutChildren;
	if (
		!(column instanceof Column) ||
		column.constructor !== Column ||
		column.width !== width ||
		column.fixedHeight >= 0 ||
		column.minHeight ||
		column.flowMarginTop ||
		column.flowMarginBottom ||
		column.needsHeight
	)
		return;
	const gap = column.settings.rowGap ?? column.settings.gap ?? 0;
	let height =
		column.totalInsetY + Math.max(0, column.layoutChildren.length - 1) * gap;
	for (const item of column.layoutChildren) {
		if (item.flowMarginTop || item.flowMarginBottom) return;
		if (item.constructor === Node && item.fixedHeight > 0) {
			height += item.fixedHeight;
			continue;
		}
		if (
			!(item instanceof Row) ||
			item.constructor !== Row ||
			item.fixedHeight >= 0
		)
			return;
		const labels = item.stackLabels();
		if (!labels?.length) return;
		let tallest = 0;
		for (const label of labels) {
			const size = label.intrinsicSize;
			if (!size || label.width !== size.width || label.constructor !== Text)
				return;
			tallest = Math.max(tallest, size.height);
		}
		height += item.totalInsetY + tallest;
	}
	return height;
}

/** @internal Shared native rendering for Grid and Table. */
export class GridBase extends Node {
	protected readonly tracks: GridTracks;
	protected readonly contents: boolean;
	protected readonly element: 'table' | 'grid';
	readonly #children: Node[];
	protected readonly sources: string[] = [];
	protected readonly probes: string[] = [];
	protected readonly stacks: (
		| { height: number; padding?: Node['insets'] }
		| undefined
	)[] = [];
	protected cellWidths: number[][] = [];
	protected rowHeights?: number[];

	constructor(
		grid: Grid,
		tracks: GridTracks,
		children: Node[],
		contents: boolean,
	) {
		const { settings } = grid;
		const { top, right, bottom, left } = tracks.padding;
		super({
			id: settings.id,
			href: settings.href,
			width: 0,
			marginTop: settings.marginTop,
			marginBottom: settings.marginBottom,
			paddingTop: top,
			paddingRight: right,
			paddingBottom: bottom,
			paddingLeft: left,
		});
		this.tracks = tracks;
		this.contents = contents;
		this.element = grid instanceof Table ? 'table' : 'grid';
		this.#children = children;
		for (const child of children) child.setParent(this);
	}

	get layoutChildren() {
		return this.#children;
	}
	async prepareForRender() {
		const { width, cellWidths } = gridGeometry(
			this.tracks,
			this.parent?.innerWidth ?? this.renderer.contentWidth,
		);
		this.settings.width = width;
		this.cellWidths = cellWidths;
		this.rowHeights = undefined;
		if (!this.#children.length) return;
		const leftToRight = this.renderer.usesLatinDirection;
		for (const [i, row] of this.tracks.cellRows.entries()) {
			for (const [j, { child }] of row.entries()) {
				if (child === undefined) continue;
				const body = this.#children[child];
				body.dynamicWidth = this.dynamicWidth;
				body.settings.width = this.dynamicWidth ? '100%' : cellWidths[i][j];
			}
		}
		// Prepare siblings together so intrinsic widths share one compiler query.
		await Promise.all(
			this.#children.map(async (body, child) => {
				await body.prepareForRender();
				const height = stackHeight(body, body.width);
				this.stacks[child] = height === undefined ? undefined : { height };
				const [node] = body.layoutChildren;
				// A plain left-aligned label has no visible right edge. Let the
				// cell constrain it instead of measuring its intrinsic width.
				if (
					node instanceof Text &&
					leftToRight &&
					node.settings.width === 'fit-content' &&
					node.settings.textAlign === 'left' &&
					node.settings.writingMode === 'horizontal-tb' &&
					!node.settings.alignSelf &&
					!node.settings.language &&
					!node.settings.linkFactory &&
					!node.settings.headingLevel &&
					!node.settings.backgroundColor &&
					!node.borderFrame()
				) {
					node.settings.width = '100%';
				}
				// A top-aligned, indivisible cell already contains a full-width column.
				if (
					this.tracks.alignItems === 'start' &&
					node instanceof Column &&
					node.width === body.width &&
					node.fixedHeight < 0 &&
					!node.minHeight &&
					!node.emptyFlowBox &&
					!node.flowMarginTop &&
					!node.flowMarginBottom
				) {
					const stack = this.stacks[child];
					if (
						stack &&
						!node.settings.backgroundColor &&
						!node.settings.href &&
						!node.borderFrame() &&
						node.breakAfter === 'auto'
					) {
						stack.padding = node.insets;
						this.sources[child] = await node.content();
						return;
					}
					this.sources[child] = await node.toTypst();
					return;
				}
				this.sources[child] = await this.cellSource(body);
			}),
		);
	}

	protected async cellSource(body: Node) {
		// Align the cell box, not the contents of its fixed-height descendants.
		return `#block(breakable: false)[#align(top)[${await body.toTypst()}]]`;
	}

	get splittable(): boolean {
		return true;
	}
	protected get hasBodyContent() {
		if (this.rowHeights)
			return (
				this.rowHeights.some((height) => height > 0) ||
				(this.rowHeights.length > 1 && this.tracks.rowGap > 0)
			);
		// A fixed track or vertical cell inset guarantees positive height,
		// even before cell measurements are available.
		const { rows, cellRows } = this.tracks;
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
		const { cellBody, wrap } = cellStyle(renderer, this.warnings);
		const {
			cellRows: cells,
			columns,
			headerRows,
			columnGap,
			rowGap,
			alignItems,
			cellBorderWidth,
			emptyCells,
		} = this.tracks;
		const align = { start: 'top', center: 'horizon', end: 'bottom' }[
			alignItems
		];
		const columnSpec = columns.map((col) =>
			typeof col === 'number' ? renderer.length(col) : `${col.fr}fr`,
		);
		// Parent probes can request markup before this grid has been measured.
		const rows = this.rowHeights ?? this.tracks.rows;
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
		const cellInset = ({ child, inset }: (typeof cells)[number][number]) => {
			const padding =
				child === undefined ? undefined : this.stacks[child]?.padding;
			return typstInset(
				padding
					? {
							top: inset.top + padding.top,
							right: inset.right + padding.right,
							bottom: inset.bottom + padding.bottom,
							left: inset.left + padding.left,
						}
					: inset,
			);
		};
		const defaultInset = cellInset(cells[0][0]);
		// Keep column order physical, but let paragraphs follow the document language.
		const direction = renderer.language ? '#set text(dir: auto)\n' : '';
		const cellSpec = (row: (typeof cells)[number], i: number) =>
			row
				.map((cell, j) => {
					const { content, child, colSpan } = cell;
					const sides = cellInset(cell);
					// A quoted string is already a valid Typst cell argument.
					if (
						this.rowHeights &&
						!direction &&
						!perCellStroke &&
						colSpan === 1 &&
						sides === defaultInset &&
						child === undefined &&
						plainLabel(content) &&
						renderer.isBundledFont(
							renderer.fontFamily(undefined, {}, this.warnings),
						)
					)
						return quoted(content);
					const source =
						child === undefined
							? cellBody(content)
							: (this.probes[child] ?? this.sources[child]);
					const args = [
						colSpan > 1 && `colspan: ${colSpan}`,
						sides !== defaultInset && `inset: ${sides}`,
						perCellStroke && source && `stroke: ${stroke}`,
					].filter(Boolean);
					const body =
						child === undefined && typeof content !== 'string'
							? `#par[${source}]`
							: source;
					// Typst makes implicit cells unbreakable on fixed tracks.
					if (this.rowHeights && !args.length && !direction && source)
						return `[${body}]`;
					const value = source ? direction + body : '';
					const track = rows[i];
					const checked =
						track !== 'auto' && this.checkCell
							? this.checkCell(value, track, i, j)
							: value;
					return `cell${args.length ? `(${args.join(', ')})` : ''}[${checked}]`;
				})
				.join(',\n');
		const rowSources = cells.map(cellSpec);
		const header = headerRows
			? `table.header(repeat: true, ${rowSources.slice(0, headerRows).join(',\n')}),\n`
			: '';
		const style = `inset: ${defaultInset}, column-gutter: ${renderer.length(columnGap)}, align: ${align} + left, stroke: ${perCellStroke ? 'none' : stroke}`;
		const setup = `#let cell = ${this.element}.cell.with(breakable: false)\n${direction ? '#set text(dir: ltr)\n' : ''}`;
		if (this.contents) {
			// PDF/UA requires TOCI directly under TOC. Put the layout grid inside
			// the entry paragraph, since Typst tags grids and their cells as Div.
			const entries = rowSources.map((row, i) => {
				const height = rows[i] === 'auto' ? 'auto' : renderer.length(rows[i]);
				return `#outline.entry(1)[#par[#box(width: 100%)[#grid(columns: (${columnSpec.join(', ')},), rows: (${height},), ${style}, ${row})]]]`;
			});
			const gap = `#v(${renderer.length(rowGap)}, weak: true)`;
			return wrap(
				`#[${setup}#show outline.entry: it => it.element\n#pdf-lib-toc[${entries.join(gap)}]]`,
			);
		}
		return wrap(
			`#[${setup}#${this.element}(columns: (${columnSpec.join(', ')},), ${rowSpec}${style}, row-gutter: ${renderer.length(rowGap)},\n${header}${rowSources.slice(headerRows).join(',\n')}\n)]`,
		);
	}

	protected checkCell?(
		value: string,
		track: number,
		i: number,
		j: number,
	): string;
}
