import { describe, expect, it } from 'vitest';
import {
	Cell,
	Column,
	Delta,
	Grid,
	Node,
	Page,
	PageBreak,
	Row,
	Table,
	Text,
} from '../index.ts';
import * as jspdf from '../jspdf.ts';
import type { PdfTestEngine, Renderer } from '../playground/cases/types.ts';
import * as typst from '../typst.ts';
import { extractPdfSnapshot } from './regression/extract-pdf-snapshot.ts';
import { renderPdf } from './render-pdf.ts';

async function labels(renderer: Renderer) {
	const { pages } = await extractPdfSnapshot(await renderPdf(renderer));
	return pages.map(({ items }) => items.filter(({ text }) => text.trim()));
}

it('rejects competing vertical gaps even when one is zero', () => {
	// @ts-expect-error JavaScript callers can supply both aliases.
	expect(() => new Column({ gap: 4, rowGap: 0 })).toThrow(/gap or rowGap/);
	// @ts-expect-error JavaScript callers can supply both aliases.
	expect(() => new Page([], { gap: 0, rowGap: 4 })).toThrow(/gap or rowGap/);
});

function gapTests(engine: PdfTestEngine) {
	it('moves the first Delta line to a fresh page before splitting the rest', async () => {
		const renderer = new engine.Renderer({ size: [240, 280], margin: 10 });
		renderer.add(
			new Node({ height: 240 }),
			new Delta([{ insert: 'A\nB' }], { paragraph: { marginTop: 12 } }),
		);
		expect(
			(await labels(renderer)).map((page) => page.map((item) => item.text)),
		).toEqual([[], ['A', 'B']]);
	});

	it('allows spaces between lengths but not before units', async () => {
		expect(() => new engine.Renderer({ margin: '5 pt' })).toThrow(RangeError);
		expect(() => new engine.Renderer({ margin: [0, '5 pt'] })).toThrow(
			RangeError,
		);
		const renderer = new engine.Renderer({ margin: '5pt' });
		const row = new Row(
			[new Text('A', { width: 20 }), new Text('B', { width: 20 })],
			{ padding: '2pt 4pt', gap: '3pt', justifyContent: 'start' },
		);
		const [[a, b]] = await labels(renderer.add(row));
		expect([a.x, b.x]).toEqual([9, 32]);
	});

	it.each(['wrap', 'nowrap'] as const)(
		'shares a %s row minimum across pages and repeats only the padding',
		async (flexWrap) => {
			const renderer = new engine.Renderer({ size: [240, 280], margin: 10 });
			renderer.add(
				new Node({ height: 180 }),
				new Row([new Text('A', { width: 80 }), new Text('Z', { width: 60 })], {
					flexWrap,
					width: flexWrap === 'wrap' ? 120 : 180,
					padding: 4,
					minHeight: 140,
				}),
				new Text('Next'),
			);
			const [[a, z], [next]] = await labels(renderer);
			expect([a.text, z.text, next.text]).toEqual(['A', 'Z', 'Next']);
			// First page: 180 + 4 pt. Second page: 140 - 80 + 8 pt.
			expect(next.y - a.y).toBeCloseTo(116, 1);
		},
	);

	it.each([
		['stretch', 180, ['ABCDZ', 'EF']],
		['stretch', 230, ['AZ', 'BCDEF']],
		['flex', 180, ['ABCDZ', 'EF']],
		['minimum', 180, ['ABCDZ', 'EF']],
		['wrap', 180, ['ABCD', 'EFZ']],
		['wrap-pair', 180, ['ABCDZ', 'EFY']],
		['avoid', 180, ['', 'ABCDEFZ']],
		['fixed', 180, ['', 'ABCDEFZ']],
	] as const)(
		'paginates a %s row after %i pt',
		async (kind, height, expected) => {
			const renderer = new engine.Renderer({ size: [240, 280], margin: 10 });
			renderer.add(new Node({ height }));
			const row = new Row(
				[
					new Column(
						[new Text('A\nB\nC\nD\nE\nF', { flex: kind === 'flex' ? 1 : 0 })],
						{ width: 80 },
					),
					new Text('Z', { width: 60 }),
					...(kind === 'wrap-pair' ? [new Text('Y', { width: 120 })] : []),
				],
				{
					gap: 6,
					padding: 4,
					...(kind === 'minimum' && { minHeight: 140 }),
					...(kind === 'wrap' && { width: 110, flexWrap: 'wrap' as const }),
					...(kind === 'wrap-pair' && { flexWrap: 'wrap' as const }),
					...(kind === 'avoid' && { breakInside: 'avoid' as const }),
					...(kind === 'fixed' && { height: 130 }),
				},
			);
			renderer.add(new Column([row]));
			const pages = await labels(renderer);
			expect(
				pages.map((page) => page.map((item) => item.text).join('')),
			).toEqual(expected);
		},
	);

	it('resolves column padding before applying side overrides', async () => {
		const renderer = new engine.Renderer({ margin: 0 });
		const column = new Column({
			padding: '4px 8pt 5pt 0',
			paddingLeft: 11,
			gap: 7,
		});
		column.add(new Text('A', { height: 30 }), new Text('B', { height: 30 }));
		renderer.add(column);
		expect((await renderer.measure(column)).totalHeight).toBe(75);
		const [[a, b]] = await labels(renderer);
		expect(a.x).toBeCloseTo(11, 1);
		expect(a.y - b.y).toBeCloseTo(37, 1);
	});

	it('adds column gaps to collapsed margins, skipping empty nodes and page breaks', async () => {
		const renderer = new engine.Renderer();
		const column = new Column({ rowGap: '9pt' });
		column.add(new Text('First', { height: 30, marginBottom: 7 }));
		column.add(new Node());
		column.add(new Text('Second', { height: 30, marginTop: 4 }));
		column.add(new PageBreak());
		column.add(new Text('Third', { height: 30 }));
		renderer.add(column);
		const [[first, second], [third]] = await labels(renderer);
		expect((await renderer.measure(column)).totalHeight).toBe(106);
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
					? new Column({ gap: '15pt' })
					: new Row({
							width: 90,
							flexWrap: 'wrap',
							gap: '15pt',
						});
			for (const text of ['One', 'Two', 'Three', 'Four']) {
				box.add(new Text(text, { width: 80, height: 50 }));
			}
			renderer.add(box);
			const pages = await labels(renderer);
			expect((await renderer.measure(box)).totalHeight).toBe(245);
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
			for (const settings of [
				{ gap: '3pt 12pt', rowGap: 0 },
				{ gap: ['8px', 9], columnGap: 0 },
			] as const) {
				const texts = ['Left', 'Right', 'Next', 'End'];
				if (kind === 'Row') {
					const row = new Row({
						...settings,
						width: 112,
						flexWrap: 'wrap',
						justifyContent: 'start',
					});
					for (const text of texts)
						row.add(new Text(text, { width: 50, height: 35 }));
					renderer.add(row);
				} else {
					const Layout = kind === 'Grid' ? Grid : Table;
					renderer.add(
						new Layout(
							texts.map((text) => new Cell(text)),
							{
								...settings,
								gridTemplateColumns: '50pt  50pt',
								gridTemplateRows: '35pt 35pt',
							},
						),
					);
				}
			}
			const [[a, b, c, , e, f, g]] = await labels(renderer);
			expect(b.x - a.x).toBeCloseTo(62, 1);
			expect(a.y - c.y).toBeCloseTo(35, 1);
			expect(f.x - e.x).toBeCloseTo(50, 1);
			expect(e.y - g.y).toBeCloseTo(41, 1);
		},
	);
}

describe('jsPDF', () => gapTests(jspdf));
describe('Typst', () => gapTests(typst));
