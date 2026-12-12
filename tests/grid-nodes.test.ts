import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { assert, describe, expect, it } from 'vitest';
import {
	Cell,
	Column,
	Grid,
	Image,
	Node,
	Page,
	PageBreak,
	Paragraph,
	type RenderResult,
	Row,
	Table,
	Text,
} from '../index.ts';
import { Renderer as JsPdf } from '../jspdf.ts';
import { Renderer as Typst } from '../typst.ts';

async function pages({ pdf, diagnostics }: RenderResult) {
	assert(pdf, JSON.stringify(diagnostics.errors));
	const task = getDocument({ data: new Uint8Array(pdf) });
	try {
		const doc = await task.promise;
		return await Promise.all(
			Array.from({ length: doc.numPages }, async (_, i) => {
				const page = await doc.getPage(i + 1);
				return (await page.getTextContent()).items.flatMap((item) =>
					'str' in item && item.str.trim()
						? [
								{
									text: item.str.trim(),
									x: item.transform[4],
									y: item.transform[5],
								},
							]
						: [],
				);
			}),
		);
	} finally {
		await task.destroy();
	}
}

const single = { gridTemplateColumns: ['1fr'] } as const;
const grid = (node: Node) => new Grid([new Cell(node)], single);

it('preserves literal labels and distinct widths in repeated Typst layouts', async () => {
	const labels = ['A', 'width: 12pt', '#"arg1"', 'B [#pagebreak()]'];
	const rows = labels.map(
		(label, i) =>
			new Row(
				[
					new Text(label, { width: 125 + i * 10 }),
					new Text('X', { width: 30 }),
				],
				{ width: 'fit-content', gap: 0, justifyContent: 'start' },
			),
	);
	const renderer = new Typst({ margin: 0 });
	renderer.add(
		new Grid(
			rows.map((row) => new Cell(row)),
			{ ...single, cellBorderWidth: 0, cell: { padding: 0 } },
		),
	);
	const [items] = await pages(await renderer.toArrayBuffer());
	expect(
		items.filter((item) => item.text !== 'X').map((item) => item.text),
	).toEqual(labels);
	expect(
		items.filter((item) => item.text === 'X').map((item) => Math.round(item.x)),
	).toEqual([125, 135, 145, 155]);
});

it('keeps repeated Typst grid content local to each explicit page', async () => {
	const renderer = new Typst();
	for (const label of ['North', 'South']) {
		const cell = new Cell(new Column([new Text(label)]));
		renderer.addPage(
			new Grid([cell, cell], { gridTemplateColumns: ['1fr', '1fr'] }),
		);
	}
	const result = await pages(await renderer.toArrayBuffer());
	expect(result.map((items) => items.map((item) => item.text))).toEqual([
		['North', 'North'],
		['South', 'South'],
	]);
});

for (const [name, Renderer] of [
	['jsPDF', JsPdf],
	['Typst', Typst],
] as const) {
	describe(name, () => {
		it('sizes each placement to its padded span, including the internal gap', async () => {
			const row = new Row([
				new Node({ width: '50%', height: 10 }),
				new Text('X', { width: '50%' }),
			]);
			const node = new Grid([new Cell(row, { colSpan: 2 }), new Cell(row)], {
				gridTemplateColumns: [50, '1fr', 40],
				columnGap: 10,
				width: '80%',
				maxWidth: '70%',
				padding: 5,
				cellBorderWidth: 1,
				cell: { paddingLeft: 5, paddingRight: 11 },
			});
			const renderer = new Renderer({ margin: 0, size: 300 });
			expect((await renderer.measure(node, { width: 250 })).width).toBeCloseTo(
				175,
			);
			const [[first, second]] = await pages(
				await renderer.add(node).toArrayBuffer(),
			);
			// 210pt outer width, 200pt of tracks, 150pt and 40pt spans, 18pt cell insets.
			expect(first.x).toBeCloseTo(5 + 6 + 132 / 2, 1);
			expect(second.x).toBeCloseTo(5 + 160 + 6 + 22 / 2, 1);
		});

		it('keeps intrinsic label widths aligned with their placements in a grid', async () => {
			const renderer = new Renderer({ size: 400, margin: 0 });
			const label = new Text('Plot');
			const wide = new Text('Plot', {
				paddingLeft: 3,
				paddingRight: 9,
				fontSize: 18,
			});
			const labels = [label, wide, label, wide];
			const cells = labels.map(
				(text) =>
					new Cell(
						new Row([text, new Text('X')], { width: 'fit-content', gap: 7 }),
					),
			);
			const grid = new Grid(cells, {
				gridTemplateColumns: ['1fr', '1fr'],
				cell: { padding: 0 },
				cellBorderWidth: 0,
			});
			const [items] = await pages(await renderer.add(grid).toArrayBuffer());
			const markers = items.filter(({ text }) => text === 'X');
			expect(markers).toHaveLength(4);
			const narrowWidth = (await renderer.measure(label)).width;
			const wideWidth = (await renderer.measure(wide)).width;
			for (const [i, marker] of markers.entries())
				expect(marker.x).toBeCloseTo(
					(i % 2 ? 200 + wideWidth : narrowWidth) + 7,
					1,
				);
		});

		it('measures image assets when the grid is the only source of height probes', async () => {
			const renderer = new Renderer({ size: 200, margin: 0 });
			const source = new URL('../images/logo.png', import.meta.url).href;
			renderer.add(
				new Grid(
					[
						new Cell(new Text('Above')),
						new Cell(new Image(source, { width: 100, height: 40 })),
						new Cell(new Text('Below')),
					],
					{
						...single,
						cellBorderWidth: 0,
						cell: { padding: 0 },
						gridTemplateRows: [30, 'auto', 30],
					},
				),
			);
			const [[above, below]] = await pages(await renderer.toArrayBuffer());
			expect(above.y - below.y).toBeCloseTo(70, 1);
		});

		it('aligns indivisible node boxes inside fixed rows', async () => {
			const renderer = new Renderer({ margin: 0 });
			for (const alignItems of ['start', 'center', 'end'] as const) {
				renderer.add(
					new Grid([new Cell(new Column([new Text('X')], { height: 20 }))], {
						...single,
						alignItems,
						gridTemplateRows: [70],
						cellBorderWidth: 0,
						cell: { padding: 5 },
					}),
				);
			}
			const [[a, b, c]] = await pages(await renderer.toArrayBuffer());
			expect(a.y - b.y).toBeCloseTo(90, 1);
			expect(b.y - c.y).toBeCloseTo(90, 1);
		});

		it('paginates mixed rich text and nested nodes only between rows', async () => {
			const renderer = new Renderer({ size: 160, margin: 10 });
			const node = new Grid(
				[
					new Cell([{ text: 'first' }]),
					new Cell(
						new Column(
							[
								grid(new Paragraph('nested')),
								new Table([new Cell('table')], single),
							],
							{ minHeight: 90 },
						),
					),
					new Cell(new Text('last')),
				],
				{ ...single, gridTemplateRows: [70, 'auto', 'auto'] },
			);
			const result = await pages(await renderer.add(node).toArrayBuffer());
			expect(result.map((page) => page.map(({ text }) => text))).toEqual([
				['first'],
				['nested', 'table', 'last'],
			]);
		});

		it('rejects overflowing cells, invalid descendants and cycles', async () => {
			const column = new Column();
			const cycle = grid(column);
			column.add(cycle);
			for (const [node, code] of [
				[cycle, 'invalid-nesting'],
				[grid(new Page()), 'invalid-nesting'],
				[grid(new Column([new PageBreak()])), 'invalid-page-break'],
				[grid(new Node({ width: 135, height: 10 })), 'horizontal-overflow'],
				[
					grid(new Column([new Row([new Text('One\nTwo', { height: 10 })])])),
					'vertical-overflow',
				],
				[
					grid(
						new Column([new Column([new Text('One\nTwo')], { height: 10 })]),
					),
					'vertical-overflow',
				],
				[
					grid(
						new Column([new Node({ height: 70 }), new Node({ height: 70 })]),
					),
					'vertical-overflow',
				],
				[
					new Grid([new Cell(new Node({ height: 20 }))], {
						...single,
						gridTemplateRows: [28],
					}),
					'vertical-overflow',
				],
			] as const) {
				const result = await new Renderer({ size: 160, margin: 10 })
					.add(node)
					.toArrayBuffer();
				expect(result.pdf).toBeNull();
				expect(result.diagnostics.errors).toContainEqual(
					expect.objectContaining({ code }),
				);
			}
		});
	});
}
