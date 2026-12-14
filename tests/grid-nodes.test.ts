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
	type TextSettings,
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

describe('Typst grid height groups', () => {
	const tracks = { ...single, cellBorderWidth: 0, cell: { padding: 0 } };

	it.each([
		[1, 8, 1],
		[2, 0, 1],
		[2, 8, 2],
	])(
		'counts gaps only between zero-height rows (%i rows, %i pt gap)',
		async (count, rowGap, expectedPages) => {
			const cells = Array.from(
				{ length: count },
				() => new Cell(new Text('Zero', { fontSize: 0 })),
			);
			const result = await new Typst({ language: 'en' })
				.add(
					new Grid(cells, { ...tracks, rowGap }),
					new PageBreak(),
					new Text('End'),
				)
				.toArrayBuffer();
			expect(await pages(result)).toHaveLength(expectedPages);
			expect(result.diagnostics.warnings.map(({ code }) => code)).toEqual(
				expectedPages === 1 ? ['empty-body-node'] : [],
			);
		},
	);

	it('checks the full unbreakable stack with collapsed margins and fractional tracks', async () => {
		const caption = new Text('Caption', { marginBottom: 8 });
		const { height } = await new Typst().measure(caption);
		const panel = (limit: number) =>
			new Column(
				[
					caption,
					new Text('', { marginBottom: 40 }),
					new Grid(
						[
							new Cell(new Node({ height: 20 })),
							new Cell(new Node({ height: 17.5 })),
						],
						{
							...tracks,
							gridTemplateRows: [25, 'auto'],
							rowGap: 3.25,
							marginTop: 5,
						},
					),
				],
				{ height: limit, paddingTop: 7, paddingBottom: 9, gap: 2 },
			);
		const required = 7 + height + 8 + 2 + 25 + 3.25 + 17.5 + 9;
		const fit = await new Typst().add(panel(required)).toArrayBuffer();
		assert(fit.pdf, JSON.stringify(fit.diagnostics.errors));
		const overflow = await new Typst()
			.add(panel(required - 0.02))
			.toArrayBuffer();
		expect(overflow.pdf).toBeNull();
		expect(overflow.diagnostics.errors).toMatchObject([
			{ code: 'vertical-overflow', path: 'body[0][0]' },
		]);
	});

	function card(
		label: string,
		{
			text,
			gap = 4,
			padding = 6,
			bar = 6,
		}: {
			text?: TextSettings;
			gap?: number;
			padding?: number;
			bar?: number;
		} = {},
	) {
		return new Cell(
			new Column(
				[
					new Row(
						[
							new Text('Plot'),
							new Text(label, { fontWeight: 'bold', ...text }),
						],
						{ width: 'fit-content', gap: 4 },
					),
					new Node({ width: '35%', height: bar, backgroundColor: '#006357' }),
				],
				{ gap, padding },
			),
		);
	}

	it('preserves individual labels without splitting equal-height cards', async () => {
		const renderer = new Typst({
			size: [200, 80],
			margin: 0,
			fontPreset: 'latin-cyrillic',
		});
		const labels = ['1', 'Wide', 'Москва', '4'];
		renderer.add(
			new Grid(
				labels.map((label) => card(label)),
				tracks,
			),
		);
		const result = await pages(await renderer.toArrayBuffer());
		expect(result.map((page) => page.map((item) => item.text))).toEqual([
			['Plot', '1', 'Plot', 'Wide'],
			['Plot', 'Москва', 'Plot', '4'],
		]);
		const { height } = await renderer.measure(new Grid([card('Wide')], tracks));
		for (const page of result)
			expect(page[0].y - page[2].y).toBeCloseTo(height);
	});

	it('adds asymmetric column padding to the cell inset without shifting adjacent cells', async () => {
		const renderer = new Typst({ margin: 0 });
		const padded = new Column(
			[new Row([new Text('Inset')], { width: 'fit-content' })],
			{
				paddingLeft: 7,
				paddingRight: 4,
				paddingTop: 6,
				paddingBottom: 2,
			},
		);
		const cells = [
			new Cell(padded, { paddingLeft: 11, paddingTop: 8 }),
			new Cell('Plain'),
		];
		renderer.add(
			new Grid(cells, { ...tracks, gridTemplateColumns: [100, 120] }),
		);
		const [items] = await pages(await renderer.toArrayBuffer());
		expect(items.map((item) => item.x)).toEqual([18, 100]);
		expect(items[1].y - items[0].y).toBeCloseTo(14);
	});

	it('keeps per-cell insets and the tallest member of each auto row', async () => {
		const renderer = new Typst({ margin: 0 });
		const first = card('A');
		const padded = new Cell(card('B').content, { paddingBottom: 8 });
		const taller = card('C', { bar: 20 });
		const { height } = await renderer.measure(new Grid([first], tracks));
		const grid = new Grid(
			[first, padded, taller, card('D'), first, card('E')],
			{
				...tracks,
				gridTemplateColumns: [150, 150],
				rowGap: 3,
			},
		);
		const [items] = await pages(await renderer.add(grid).toArrayBuffer());
		const labels = items.filter((item) => item.text === 'Plot');
		expect(labels).toHaveLength(6);
		expect(labels[0].y - labels[2].y).toBeCloseTo(height + 8 + 3, 2);
		expect(labels[2].y - labels[4].y).toBeCloseTo(height + 14 + 3, 2);
	});

	it('repeats only the table header when equal-height body rows paginate', async () => {
		const renderer = new Typst({ size: [200, 85], margin: 0 });
		renderer.add(
			new Table([card('Header'), card('A'), card('B')], {
				...tracks,
				headerRows: 1,
			}),
		);
		const result = await pages(await renderer.toArrayBuffer());
		expect(result.map((page) => page.map((item) => item.text))).toEqual([
			['Plot', 'Header', 'Plot', 'A'],
			['Plot', 'Header', 'Plot', 'B'],
		]);
	});

	it.each([
		['larger font', card('B', { text: { fontSize: 20 } })],
		['capped width', card('two words', { text: { maxWidth: 35 } })],
		['explicit newline', card('two\nlines')],
		['fixed width', card('two words', { text: { width: 35 } })],
		['larger gap', card('B', { gap: 7 })],
		['larger inset', card('B', { padding: 8 })],
		['taller box', card('B', { bar: 10 })],
		['nested grid', new Cell(new Column([grid(new Node({ height: 50 }))]))],
	] as const)(
		'reports overflow on the correct row for a %s',
		async (_, taller) => {
			const renderer = new Typst();
			renderer.add(
				new Grid([card('A'), taller], {
					...tracks,
					gridTemplateRows: [40, 40],
				}),
			);
			const { pdf, diagnostics } = await renderer.toArrayBuffer();
			expect(pdf).toBeNull();
			expect(diagnostics.errors).toContainEqual(
				expect.objectContaining({
					code: 'vertical-overflow',
					message: 'Grid row 2 content exceeds its track height.',
				}),
			);
		},
	);

	it('checks each track at the fractional height boundary even for equivalent cards', async () => {
		const renderer = new Typst();
		const { height } = await renderer.measure(new Grid([card('A')], tracks));
		renderer.add(
			new Grid([card('B'), card('CCC')], {
				...tracks,
				gridTemplateRows: [height, height - 0.02],
			}),
		);
		const { diagnostics } = await renderer.toArrayBuffer();
		expect(diagnostics.errors.map((error) => error.message)).toEqual([
			'Grid row 2 content exceeds its track height.',
		]);
	});
});

it('fits plain Typst labels and cells like equivalent fully styled content', async () => {
	async function render(explicit: boolean) {
		const renderer = new Typst({ margin: 0, size: 500 });
		const rows = ['office AV', 'Γειά', 'office AV', 'two words to wrap'].map(
			(text, i) =>
				new Row(
					[
						new Text(text, {
							fontFamily: explicit ? 'Source Sans 3' : undefined,
							fontWeight: i % 2 ? 'bold' : 'normal',
							fontStyle: i >= 2 ? 'italic' : 'normal',
							fontSize: 11 + i,
							maxWidth: i === 3 ? 45 : 200,
						}),
						new Text('Marker'),
					],
					{ width: 'fit-content', gap: 5 },
				),
		);
		const cells = ['Short', 'A much longer cell that must wrap', 'Last'].map(
			(text) => new Cell(explicit ? [{ text }] : text),
		);
		const paragraph = () =>
			new Text(
				'Example a wide line of text that will wrap over multiple lines.',
				{
					fontFamily: explicit ? 'Source Sans 3' : undefined,
					lineHeight: 1.8,
				},
			);
		renderer.add(
			...rows,
			new Table(cells, { gridTemplateColumns: [80] }),
			new Column([paragraph(), paragraph()], { width: 160, gap: 7 }),
			new Column([new Column([paragraph()], { width: 160 })], {
				alignItems: 'center',
			}),
		);
		return pages(await renderer.toArrayBuffer());
	}
	const expected = await render(true);
	expect(expected.flat().filter((item) => item.text === 'Marker')).toHaveLength(
		4,
	);
	expect(await render(false)).toEqual(expected);
});

it('distributes the grown height inside a nested Typst column', async () => {
	const renderer = new Typst({ margin: 0, size: 400 });
	renderer.add(
		new Column(
			[
				new Column(
					[
						new Node({ height: 10, flexGrow: 1 }),
						new Text('Inside', { height: 30 }),
					],
					{ height: 60, flexGrow: 1 },
				),
				new Text('Outside', { height: 20 }),
			],
			{ height: 200, gap: 7 },
		),
	);
	const [[inside, outside]] = await pages(await renderer.toArrayBuffer());
	expect(inside.y - outside.y).toBeCloseTo(37);
});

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
