import type { Diagnostic } from '../shared/layout-diagnostics.ts';
import { isPlainCell } from '../shared/table.ts';
import type { TypstDocument as Renderer } from './document.ts';
import { Text } from './nodes.ts';
import { cellStyle, GridBase } from './table.ts';
// Typst clamps overfull lines. For wrapping content, probe slightly wider
// for overflow but always take the height at the actual column width.
export function cellMeasurement(renderer: Renderer, query: string) {
	const { wrap } = cellStyle(renderer);
	// Apply the shared cell style once, without changing the other probes' context.
	return wrap(`#let cell-size(w, content) = {
		let body = par(content)
		let size = measure(body)
		if size.width <= w { (size.height / 1pt, size.width / 1pt) }
		else { (measure(body, width: w).height / 1pt, measure(body, width: w + 0.05pt).width / 1pt) }
	}\n${query}`);
}

export class GridLayout extends GridBase {
	/** @internal A potentially empty grid still needs a probe before omission. */
	get canCheckRowsDuringLayout() {
		const { rows, rowGap, headerRows } = this.tracks;
		return (
			!this.contents &&
			!headerRows &&
			rows.every((row) => row === 'auto') &&
			(this.hasBodyContent || (rows.length > 1 && rowGap > 0))
		);
	}

	/** @internal Fixed boxes and single-line labels need no second layout. */
	cellStackHeight(index: number) {
		const stack = this.stacks[index];
		return stack?.sizes ? undefined : stack?.height;
	}

	/** @internal Both parent and cell probes need only the link sample. */
	async prepareLinkProbes() {
		for (const [child, body] of this.layoutChildren.entries()) {
			const [node] = body.layoutChildren;
			if (
				!(node instanceof Text) ||
				!node.settings.href ||
				node.measurementOnly
			)
				continue;
			node.measurementOnly = true;
			try {
				this.probes[child] = await this.cellSource(body);
			} finally {
				node.measurementOnly = false;
			}
		}
	}

	/** @internal Contents entries use separate outline paragraphs, not a single grid. */
	get canSumRows() {
		return !this.contents;
	}
	get measuredHeight() {
		const rows = this.rowHeights;
		if (!rows) return undefined;
		return rows.reduce(
			(sum, row) => sum + row,
			this.totalInsetY + (rows.length - 1) * this.tracks.rowGap,
		);
	}
	collectLabels(labels: Set<string>) {
		if (!this.renderer.paragraphFont().bundledBase) return;
		for (const row of this.tracks.cellRows) {
			for (const { content, child } of row) {
				if (child === undefined && isPlainCell(content)) labels.add(content);
			}
		}
	}

	/** @internal Measure cell content, not a separate table for each header + row. */
	fitProbes(
		measure: (expression: string) => number,
		measureText: (expression: string) => number,
		natural?: Map<string, { width: number; height: number }>,
	) {
		const { cellBody } = cellStyle(this.renderer, this.warnings);
		return this.tracks.cellRows.map((row, i) =>
			row.map(({ content, child }, j) => {
				const width = this.cellWidths[i][j];
				if (child !== undefined) {
					const height = this.stacks[child]?.height;
					if (height !== undefined) return { width, height };
					return measure(
						`(measure(block(width: ${width}pt)[${this.probes[child] ?? this.sources[child]}]).height / 1pt, 0)`,
					);
				}
				const size = typeof content === 'string' && natural?.get(content);
				if (size && size.width <= width) return size;
				const source = cellBody(content);
				return source
					? { text: measureText(`cell-size(${width}pt, [${source}])`) }
					: undefined;
			}),
		);
	}

	/** @internal Each cell spans one row, so its tallest padded paragraph sets the auto height. */
	checkFit(
		probes: ReturnType<GridLayout['fitProbes']>,
		sizes: [number, number][],
		cellSizes: [number, number][],
		limit: number,
		breakable: boolean,
	): Omit<Diagnostic, 'path'> | undefined {
		const { rows, headerRows, rowGap, cellRows } = this.tracks;
		const name = this.element === 'table' ? 'Table' : 'Grid';
		const heights: number[] = [];
		for (const [i, row] of cellRows.entries()) {
			let height = 0;
			for (const [j, { inset }] of row.entries()) {
				const index = probes[i][j];
				const [h, w] =
					index === undefined
						? [0, 0]
						: typeof index === 'number'
							? sizes[index]
							: 'text' in index
								? cellSizes[index.text]
								: [index.height, index.width];
				if (w > this.cellWidths[i][j] + 0.01)
					return {
						code: 'horizontal-overflow',
						message: `${name} row ${i + 1}, cell ${j + 1} content exceeds its available width.`,
					};
				height = Math.max(height, h + inset.top + inset.bottom);
			}
			heights.push(height);
		}
		const tracks = rows.map((row, i) => (row === 'auto' ? heights[i] : row));
		if (breakable) {
			const header =
				tracks.slice(0, headerRows).reduce((sum, h) => sum + h, 0) +
				Math.max(0, headerRows - 1) * rowGap;
			const available = limit - this.totalInsetY + 0.01;
			if (rows.length === headerRows && header > available)
				return {
					code: 'vertical-overflow',
					message: 'Table header does not fit in a fresh page body.',
				};
			for (let i = headerRows; i < rows.length; i++) {
				if (header + (headerRows ? rowGap : 0) + tracks[i] > available)
					return {
						code: 'vertical-overflow',
						message: `${name} row ${i + 1}${headerRows ? ' and its repeated header' : ''} do not fit in a fresh page body.`,
					};
			}
		}
		for (const [i, row] of rows.entries()) {
			if (row !== 'auto' && heights[i] > row + 0.01)
				return {
					code: 'vertical-overflow',
					message: `${name} row ${i + 1} content exceeds its track height.`,
				};
		}
		this.rowHeights = tracks;
		this.probes.length = 0;
	}
}
