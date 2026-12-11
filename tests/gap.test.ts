import { describe, expect, it } from 'vitest';
import * as jspdf from '../index.ts';
import type { PdfTestEngine, Renderer } from '../playground/cases/types.ts';
import * as typst from '../typst.ts';
import { extractPdfSnapshot } from './regression/extract-pdf-snapshot.ts';
import { renderPdf } from './render-pdf.ts';

async function labels(renderer: Renderer) {
	const { pages } = await extractPdfSnapshot(await renderPdf(renderer));
	return pages.map(({ items }) => items.filter(({ text }) => text.trim()));
}

function gapTests<R extends Renderer>(engine: PdfTestEngine<R>) {
	it('adds column gaps to collapsed margins, skipping empty nodes and page breaks', async () => {
		const renderer = new engine.Renderer();
		const column = new engine.Column(renderer, { gap: 25, rowGap: '9pt' });
		column.addNode(
			new engine.Text(renderer, 'First', { height: 30, marginBottom: 7 }),
		);
		column.addNode(new engine.Node(renderer));
		column.addNode(
			new engine.Text(renderer, 'Second', { height: 30, marginTop: 4 }),
		);
		column.addNode(new engine.PageBreak(renderer));
		column.addNode(new engine.Text(renderer, 'Third', { height: 30 }));
		expect(column.totalHeight).toBe(106);
		renderer.addNode(column);
		const [[first, second], [third]] = await labels(renderer);
		expect(first.y - second.y).toBeCloseTo(46, 1);
		expect(third.y).toBeCloseTo(first.y, 1);
	});

	it.each(['Column', 'Row'] as const)(
		'discards %s gaps at natural page breaks',
		async (kind) => {
			const renderer = new engine.Renderer({
				size: [220, 180],
				marginTop: 10,
				marginBottom: 10,
			});
			const box =
				kind === 'Column'
					? new engine.Column(renderer, { gap: '15pt' })
					: new engine.Row(renderer, {
							width: 90,
							flexWrap: 'wrap',
							gap: '15pt',
						});
			for (const text of ['One', 'Two', 'Three', 'Four']) {
				box.addNode(new engine.Text(renderer, text, { width: 80, height: 50 }));
			}
			expect(box.totalHeight).toBe(245);
			renderer.addNode(box);
			const pages = await labels(renderer);
			expect(pages.map((page) => page.map((item) => item.text))).toEqual([
				['One', 'Two'],
				['Three', 'Four'],
			]);
			expect(pages[0][0].y).toBeCloseTo(pages[1][0].y, 1);
			for (const [a, b] of pages) expect(a.y - b.y).toBeCloseTo(65, 1);
		},
	);

	it.each(['Row', 'Grid', 'Table'] as const)(
		'applies gap and explicit axis overrides to %s',
		async (kind) => {
			const renderer = new engine.Renderer();
			for (const overrides of [{ rowGap: 0 }, { columnGap: 0 }]) {
				const settings = { gap: '12pt' as const, ...overrides };
				const texts = ['Left', 'Right', 'Next', 'End'];
				if (kind === 'Row') {
					const row = new engine.Row(renderer, {
						...settings,
						width: 112,
						flexWrap: 'wrap',
						justifyContent: 'flex-start',
					});
					for (const text of texts)
						row.addNode(
							new engine.Text(renderer, text, { width: 50, height: 35 }),
						);
					renderer.addNode(row);
				} else {
					renderer.addNode(
						new engine[kind](
							renderer,
							texts.map((text) => new engine.GridCell(text)),
							{
								...settings,
								gridTemplateColumns: [50, 50],
								gridTemplateRows: [35, 35],
							},
						),
					);
				}
			}
			const [[a, b, c, , e, f, g]] = await labels(renderer);
			expect(b.x - a.x).toBeCloseTo(62, 1);
			expect(a.y - c.y).toBeCloseTo(35, 1);
			expect(f.x - e.x).toBeCloseTo(50, 1);
			expect(e.y - g.y).toBeCloseTo(47, 1);
		},
	);
}

describe('jsPDF', () => gapTests(jspdf));
describe('Typst', () => gapTests(typst));
