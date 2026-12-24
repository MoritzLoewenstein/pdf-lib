import { prepareRow } from '../shared/flex.ts';
import { alignment } from '../shared/node-settings.ts';
import { isEmptyCell, isPlainCell } from '../shared/table.ts';
import type { BackgroundSettings } from '../shared/types.ts';
import { rgba } from './direct.ts';
import { directBackground } from './direct-image.ts';
import { compactLabel, directCellText, directText } from './direct-text.ts';
import type { TypstDocument } from './document.ts';
import { Column, Node, RichTextFlow, Row, Text } from './nodes.ts';
import { GridBase } from './table.ts';

type Lower = (node: Node) => unknown;
type Background = Awaited<ReturnType<typeof directBackground>>;
type Track = number | { fr: number } | null;
type Cell = {
	label?: string;
	item?: unknown;
	text?: unknown;
	flex?: boolean;
	background?: Background;
	align?: 'start' | 'center' | 'end' | 'stretch';
	fill?: number[];
	inset?: number[];
	span?: number;
	stroke?: number;
	minimum?: number;
	limit?: number;
};

// A cell's track already bounds its label stack. No sibling needs the
// individual widths in JavaScript before Typst places the complete stack.
function cellLabels(row: Row) {
	if (
		row.settings.width !== 'fit-content' ||
		row.nodes.length < 2 ||
		row.settings.flexWrap === 'wrap' ||
		row.minHeight ||
		row.fixedHeight >= 0 ||
		!row.renderer.usesLatinDirection
	)
		return;
	let parent = row.parent;
	while (parent instanceof Column && parent.settings.width !== 'fit-content')
		parent = parent.parent;
	if (!(parent instanceof GridBase)) return;
	if (
		row.nodes.every(
			(node): node is Text =>
				node instanceof Text &&
				node.plainText &&
				node.settings.width === 'fit-content' &&
				!node.settings.flexGrow &&
				node.settings.maxWidth === undefined &&
				['start', 'stretch'].includes(
					alignment(row.settings.alignItems, node.settings.alignSelf) ??
						'stretch',
				),
		)
	)
		return row.nodes;
}

// A fit-content sibling is still unmeasured here. Typst can resolve a zero-
// basis grower against the space left over by an auto track in the same grid.
export async function prepareDirectRow(
	row: Row,
	fit?: (items: Node[]) => Promise<void>,
) {
	const grows = ({ settings: s }: Node) =>
		s.flexGrow || (s.width === undefined && s.flexBasis === undefined);
	row.nativeFlex =
		(!fit ||
			(row.settings.width !== 'fit-content' &&
				row.nodes.every((node) => node instanceof Text && node.plainText))) &&
		row.settings.flexWrap !== 'wrap' &&
		row.nodes.some((n) => !grows(n) && n.settings.width === 'fit-content') &&
		row.nodes.some(grows) &&
		row.nodes.every(
			({ settings: s }) =>
				!s.flexBasis &&
				s.maxWidth === undefined &&
				!(
					s.flexGrow &&
					typeof s.width === 'number' &&
					s.flexBasis === undefined
				),
		);
	if (row.nativeFlex || cellLabels(row)) {
		await Promise.all(row.nodes.map((child) => child.prepareForRender()));
		return;
	}
	await prepareRow(row.nodes, row, row.settings, Node, fit);
	row.wrap();
}

// prepareRow has already distributed flex bases, caps and grow weights. Only
// intrinsic widths and unclaimed justification space need native tracks.
function rowLine(
	row: Row,
	lower: Lower,
	renderer: TypstDocument,
	allocated = row.fixedHeight,
) {
	const { columnGap, alignItems } = row.settings;
	const justifyContent = row.nativeFlex ? 'start' : row.settings.justifyContent;
	const columns: Track[] = [];
	const cells: Cell[] = [];
	const gutters: number[] = [];
	// Intrinsic labels in an unbreakable table cell form one horizontal
	// stack. A grid would add a separate tagged group around each label.
	const intrinsic = cellLabels(row);
	const labels = intrinsic ?? row.stackLabels();
	if (
		labels?.length &&
		(intrinsic ||
			labels.every(
				(label) =>
					label.intrinsicSize?.width === label.width &&
					label.intrinsicSize.height <=
						label.lineAdvance - label.leading + 0.01,
			))
	) {
		const compact =
			renderer.useBundledFonts &&
			renderer.fontSize > 0 &&
			labels.every((label) => {
				const s = label.settings;
				return (
					(s.fontSize ?? renderer.fontSize) === renderer.fontSize &&
					(s.lineHeight ?? renderer.lineHeight) === renderer.lineHeight &&
					compactLabel(label)
				);
			});
		return {
			columns,
			gutters,
			rows: [],
			stack: columnGap,
			labels: compact ? [renderer.fontSize, renderer.lineHeight] : undefined,
			cells: compact
				? labels.map((label) => ({
						label: label.lines[0],
						bold: label.settings.fontWeight === 'bold',
					}))
				: labels.map((label) => ({
						text: directText(label, renderer, undefined, true),
					})),
		};
	}
	const spread =
		justifyContent === 'space-between' &&
		(row.nodes.some((child) => child.settings.width === 'fit-content') ||
			row.remainingWidth() > 1e-8);
	function append(track: Track, cell: Cell, gap = 0) {
		if (columns.length) gutters.push(gap);
		columns.push(track);
		cells.push(cell);
	}
	if (justifyContent === 'center' || justifyContent === 'end')
		append({ fr: 1 }, {});
	for (const [index, child] of row.nodes.entries()) {
		const s = child.settings;
		const align = alignment(alignItems, s.alignSelf);
		const grow =
			row.nativeFlex && (s.flexGrow ?? (s.width === undefined ? 1 : 0));
		const item = lower(child);
		if (item === undefined) return;
		const top = child.flowMarginTop;
		const bottom = child.flowMarginBottom;
		const gap = index ? (spread ? columnGap / 2 : columnGap) : 0;
		if (spread && index) append({ fr: 1 }, {}, gap);
		append(
			grow ? { fr: grow } : s.width === 'fit-content' ? null : child.width,
			{
				item,
				flex: grow ? true : undefined,
				align:
					align === 'stretch' &&
					child instanceof Text &&
					!child.minHeight &&
					child.fixedHeight < 0 &&
					!s.href &&
					child.settings.writingMode !== 'sideways-lr'
						? (child.settings.alignContent ?? align)
						: align,
				inset:
					(top || bottom) && !(child instanceof RichTextFlow)
						? [0, top, 0, bottom]
						: undefined,
			},
			gap,
		);
	}
	const minimum = row.minHeight - row.totalInsetY;
	if (minimum > 0) append(0, { minimum });
	if (justifyContent === 'center') append({ fr: 1 }, {});
	const height =
		allocated < 0 ? null : Math.max(0, allocated - row.totalInsetY);
	return { columns, gutters, cells, rows: [height], breakable: row.splittable };
}

export function directGrid(
	node: Row | GridBase,
	renderer: TypstDocument,
	lower: Lower,
	lookup?: (settings: BackgroundSettings) => Background,
	allocated?: number,
) {
	if (node instanceof Row) {
		const lines = [];
		for (const row of node.wraps.length ? node.wraps : [node]) {
			if (!row.nodes.length) continue;
			const line = rowLine(row, lower, renderer, allocated);
			if (!line) return;
			lines.push(line);
		}
		return { row: true, lines, lineGap: node.settings.rowGap };
	}
	const { tracks, table, rows, contents, cellWidths } = node.directTracks;
	const data = gridCells(node, renderer, lower, lookup, rows);
	if (!data) return;
	const { cells, uniform, ...style } = data;
	const lines = [];
	let header = 0;
	for (const [index, row] of cells.entries()) {
		const height = rows[index];
		if (height !== 'auto') {
			for (const cell of row) {
				if (cell.inset) cell.limit = height - cell.inset[1] - cell.inset[3];
			}
		}
		// A spanning header row has fewer items than columns.
		if (index < tracks.headerRows) header += row.length;
		if (contents) {
			lines.push({
				columns: tracks.columns,
				gutters: [tracks.columnGap],
				rows: [height === 'auto' ? null : height],
				cells: row,
			});
		}
	}
	if (contents) return { contents, lines, lineGap: tracks.rowGap };
	return {
		lines: [
			{
				table,
				...style,
				uniform: uniform && { ...uniform, widths: cellWidths[0] },
				header,
				cells: cells.flat(),
				columns: tracks.columns,
				rows: rows.map((row) => (row === 'auto' ? null : row)),
				gutters: [tracks.columnGap],
				rowGap: tracks.rowGap,
			},
		],
	};
}

export async function exportGrid(
	node: GridBase,
	renderer: TypstDocument,
	lower: (node: Node) => Promise<unknown>,
) {
	const { tracks, table, contents } = node.directTracks;
	const layers = new Map<BackgroundSettings, Background>();
	const children = new Map<Node, unknown>();
	await Promise.all([
		...Array.from(node.cellBackgrounds, async (settings) => {
			if (settings.backgroundImage)
				layers.set(settings, await directBackground(settings, renderer));
		}),
		...node.layoutChildren.map(async (child) => {
			children.set(child, await lower(child));
		}),
	]);
	const data = gridCells(
		node,
		renderer,
		(child) => children.get(child),
		(settings) => layers.get(settings),
		tracks.rows,
	);
	if (!data) return;
	const width = (value: typeof tracks.width) =>
		typeof value === 'string'
			? [0, parseFloat(value) / 100]
			: value === undefined
				? undefined
				: [value, 0];
	return {
		...data,
		table,
		contents,
		width: width(tracks.width),
		maxWidth: width(tracks.maxWidth),
		columns: tracks.columns,
		rows: tracks.rows.map((row) => (row === 'auto' ? null : row)),
		headerRows: tracks.headerRows,
		columnGap: tracks.columnGap,
		rowGap: tracks.rowGap,
	};
}

function gridCells(
	node: GridBase,
	renderer: TypstDocument,
	lower: Lower,
	lookup: ((settings: BackgroundSettings) => Background) | undefined,
	rows: GridBase['directTracks']['rows'],
) {
	const { tracks, contents } = node.directTracks;
	const { background: first, inset: padding } = tracks.cellRows[0][0];
	const shared =
		!contents &&
		first &&
		tracks.cellRows.every((row) =>
			row.every((cell) => cell.background === first),
		)
			? first
			: undefined;
	const layer = shared?.backgroundImage ? lookup?.(shared) : undefined;
	if (shared?.backgroundImage && !layer) return;
	const labels =
		!contents &&
		renderer.useBundledFonts &&
		renderer.paragraphFont().bundledBase
			? [renderer.fontSize, renderer.lineHeight]
			: undefined;
	// Regular text tables only need one copy of their column geometry.
	const uniform =
		labels &&
		!node.dynamicWidth &&
		rows.every((row) => row === 'auto') &&
		tracks.cellRows.every((row) =>
			row.every(
				({ content, child, inset, colSpan, background }) =>
					child === undefined &&
					background === shared &&
					colSpan === 1 &&
					inset.left === padding.left &&
					inset.top === padding.top &&
					inset.right === padding.right &&
					inset.bottom === padding.bottom &&
					isPlainCell(content),
			),
		);
	const cellRows: Cell[][] = [];
	for (const row of tracks.cellRows) {
		const cells: Cell[] = [];
		cellRows.push(cells);
		for (const { child, content, inset, background, colSpan } of row) {
			if (uniform && typeof content === 'string') {
				cells.push({ label: content });
				continue;
			}
			const empty = child === undefined && isEmptyCell(content);
			const cell: Cell = {
				inset: [inset.left, inset.top, inset.right, inset.bottom],
				align: tracks.alignItems,
				span: colSpan,
				stroke:
					empty && tracks.emptyCells === 'hide' ? 0 : tracks.cellBorderWidth,
				fill:
					shared || background?.backgroundColor == null
						? undefined
						: rgba(background.backgroundColor),
			};
			if (!shared && background?.backgroundImage) {
				cell.background = lookup?.(background);
				if (!cell.background) return;
			}
			if (child !== undefined) {
				cell.item = lower(node.layoutChildren[child]);
				if (cell.item === undefined) return;
			} else if (labels && isPlainCell(content)) {
				cell.label = content;
			} else if (!empty) {
				cell.text = directCellText(content, renderer);
				if (cell.text === undefined) return;
			}
			cells.push(cell);
		}
	}
	return {
		cells: cellRows,
		labels,
		uniform: uniform
			? {
					inset: [padding.left, padding.top, padding.right, padding.bottom],
					align: tracks.alignItems,
					stroke: tracks.cellBorderWidth,
				}
			: undefined,
		background: layer,
		fill:
			shared?.backgroundColor == null
				? undefined
				: rgba(shared.backgroundColor),
	};
}
