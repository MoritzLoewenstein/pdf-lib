import { isEmptyCell, isPlainCell } from '../shared/table.ts';
import type { BackgroundSettings } from '../shared/types.ts';
import { rgba } from './direct.ts';
import { directBackground } from './direct-image.ts';
import { directCellText } from './direct-text.ts';
import type { TypstDocument } from './document.ts';
import type { Node } from './nodes.ts';
import type { GridBase } from './table.ts';

type Background = Awaited<ReturnType<typeof directBackground>>;

export async function exportGrid(
	node: GridBase,
	renderer: TypstDocument,
	lower: (node: Node) => Promise<object>,
) {
	const { tracks, table, contents } = node;
	const layers = new Map<BackgroundSettings, Background>();
	const [children] = await Promise.all([
		Promise.all(node.layoutChildren.map(lower)),
		...Array.from(tracks.cellBackgrounds, async (settings) => {
			if (settings.backgroundImage && !node.measurementOnly)
				layers.set(settings, await directBackground(settings, renderer));
		}),
	]);
	const { background: first, inset: padding } = tracks.cellRows[0][0];
	const shared =
		!contents &&
		first &&
		tracks.cellRows.every((row) =>
			row.every((cell) => cell.background === first),
		)
			? first
			: undefined;
	const labels =
		!contents &&
		renderer.useBundledFonts &&
		renderer.isBundledFont(renderer.fontFamily())
			? [renderer.fontSize, renderer.lineHeight]
			: undefined;
	// Regular text tables only need one copy of their column geometry.
	const uniform =
		labels &&
		tracks.rows.every((row) => row === 'auto') &&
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
	const cells = tracks.cellRows.map((row) =>
		row.map(({ child, content, inset, background, colSpan }) => {
			if (uniform && typeof content === 'string') return { label: content };
			const empty = child === undefined && isEmptyCell(content);
			const label = child === undefined && labels && isPlainCell(content);
			return {
				inset: [inset.left, inset.top, inset.right, inset.bottom],
				align: tracks.alignItems,
				span: colSpan,
				stroke:
					empty && tracks.emptyCells === 'hide' ? 0 : tracks.cellBorderWidth,
				fill:
					shared || background?.backgroundColor == null
						? undefined
						: rgba(background.backgroundColor),
				background: !shared && background ? layers.get(background) : undefined,
				item: child === undefined ? undefined : children[child],
				label: label ? content : undefined,
				text:
					child === undefined && !label && !empty
						? directCellText(content, renderer)
						: undefined,
			};
		}),
	);
	const width = (value: typeof tracks.width) =>
		typeof value === 'string'
			? [0, parseFloat(value) / 100]
			: value === undefined
				? undefined
				: [value, 0];
	return {
		cells,
		labels,
		uniform: uniform
			? {
					inset: [padding.left, padding.top, padding.right, padding.bottom],
					align: tracks.alignItems,
					stroke: tracks.cellBorderWidth,
				}
			: undefined,
		background: shared && layers.get(shared),
		fill:
			shared?.backgroundColor == null
				? undefined
				: rgba(shared.backgroundColor),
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
