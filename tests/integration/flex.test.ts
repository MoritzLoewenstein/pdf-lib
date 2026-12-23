import { OPS } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { expect, it } from 'vitest';
import {
	Column,
	Image,
	Node,
	type NodeSettings,
	Page,
	PageBreak,
	Row,
	Text,
} from '../../index.ts';
import type { PdfTestEngine } from '../../playground/cases/types.ts';
import * as typst from '../../typst.ts';
import { Renderer } from '../../typst.ts';
import { extractPdfSnapshot } from '../regression/extract-pdf-snapshot.ts';
import { renderPdf } from '../render-pdf.ts';

import { firstPage, pdfFills, testEngines } from './helpers.ts';

testEngines(
	'$name respects column gaps when distributing or wrapping a row',
	async ({ engine }) => {
		for (const [width, justifyContent, flexWrap, expectedOffset] of [
			[130, 'space-between', 'nowrap', 84],
			[130, 'start', 'nowrap', 60],
			[106, 'space-between', 'wrap', 60],
			[105, 'space-between', 'wrap', 0],
		] as const) {
			const renderer = new engine.Renderer();
			const row = new Row({
				width,
				justifyContent,
				flexWrap,
				columnGap: 22,
			});
			row.add(new Text('LEFT', { width: 38 }));
			row.add(new Text('RIGHT', { width: 46 }));
			renderer.add(row);
			const { items } = await firstPage(
				new Uint8Array(await renderPdf(renderer)),
			);
			const labels = items.filter(({ str }) => str.trim());
			expect(labels.map(({ str }) => str.trim())).toEqual(['LEFT', 'RIGHT']);
			const [left, right] = labels;
			expect(right.transform[4] - left.transform[4]).toBeCloseTo(
				expectedOffset,
				1,
			);
			if (expectedOffset === 0)
				expect(right.transform[5]).toBeLessThan(left.transform[5]);
			else expect(right.transform[5]).toBeCloseTo(left.transform[5], 1);
		}
	},
);

async function flexBoxes(engine: PdfTestEngine, node: Node) {
	const renderer = new engine.Renderer({ margin: 0, size: [400, 500] });
	renderer.add(node);
	const { operations } = await firstPage(
		new Uint8Array(await renderPdf(renderer)),
	);
	return pdfFills(operations)
		.filter((box) => box.color === '#ff0000')
		.map(({ bounds: [x, y, right, top] }) =>
			[x, 500 - top, right - x, top - y].map(Math.round),
		)
		.sort((a, b) => a[1] - b[1] || a[0] - b[0]);
}

testEngines(
	'$name shares automatic widths after percentage bases, caps and gaps',
	async ({ engine }) => {
		const box = { height: 20, backgroundColor: '#ff0000' } as const;
		const row = new Row(
			[
				new Node({ ...box, width: '25%' }),
				new Column({ ...box, flexBasis: '10%' }),
				new Node({ ...box, maxWidth: '15%' }),
				new Row({ ...box, width: 'auto' }),
			],
			{ padding: 20, gap: 10 },
		);
		expect(await flexBoxes(engine, new Column([row]))).toEqual([
			[20, 20, 90, 20],
			[120, 20, 36, 20],
			[166, 20, 54, 20],
			[230, 20, 150, 20],
		]);
		expect(
			await flexBoxes(
				engine,
				new Column(
					[new Node({ flexBasis: '25%', backgroundColor: '#ff0000' })],
					{ height: 220, padding: 10 },
				),
			),
		).toEqual([[10, 10, 380, 50]]);
	},
);

testEngines(
	'$name measures relative and intrinsic widths per placement',
	async ({ engine }) => {
		const renderer = new engine.Renderer({ margin: 0, size: 400 });
		const node = new Column({ width: '75%', maxWidth: '60%', height: 10 });
		const image = new Image(
			new URL('../../images/logo.png', import.meta.url).href,
			{ width: '40%', height: 'auto' },
		);
		expect((await renderer.measure(image, { width: 250 })).width).toBeCloseTo(
			100,
		);
		const badge = new Row([new Node({ flexBasis: 35, height: 5 })], {
			width: 'fit-content',
			padding: 4,
		});
		expect((await renderer.measure(badge)).width).toBeCloseTo(43);
		for (const width of [200, 300])
			expect((await renderer.measure(node, { width })).width).toBeCloseTo(
				width * 0.6,
			);
		const text = new Text('Label');
		const label = await renderer.measure(text);
		const group = new Row(
			[
				new Column([text], { width: 'fit-content', padding: 4 }),
				new Node({ width: 30, height: 10 }),
			],
			{ width: 'fit-content', gap: 7, padding: 5 },
		);
		expect((await renderer.measure(group)).width).toBeCloseTo(
			label.width + 55,
			1,
		);
		expect(
			(
				await renderer.measure(
					new Row(
						[
							new Node({ width: 80, height: 10 }),
							new Node({ width: 60, height: 10 }),
						],
						{ width: 'fit-content', flexWrap: 'wrap', gap: 5 },
					),
					{ width: 120 },
				)
			).width,
		).toBeCloseTo(80);
		const result = await renderer
			.add(new Node({ width: '-10%', height: 5 }))
			.toArrayBuffer();
		expect(result.diagnostics.errors.length).toBeGreaterThan(0);
	},
);

it('keeps nested Typst columns side by side when only the longer text spans pages', async () => {
	const renderer = new Renderer({ size: [260, 160], margin: 10 });
	for (const count of [4, 60]) {
		if (count > 4) renderer.add(new PageBreak());
		renderer.add(
			new Column([
				new Text('Overview'),
				new Row(
					[
						new Column([new Text('Left'), new Text('word '.repeat(count))], {
							width: 100,
							padding: 5,
						}),
						new Column([new Text('Right')], { width: 120, padding: 8 }),
					],
					{ gap: 20, alignItems: 'start' },
				),
			]),
		);
	}
	const { pages } = await extractPdfSnapshot(await renderPdf(renderer));
	expect(pages.length).toBeGreaterThan(2);
	for (const page of pages.slice(0, 2)) {
		expect(page.items.find((item) => item.text === 'Left')?.x).toBe(15);
		expect(page.items.find((item) => item.text === 'Right')?.x).toBe(138);
	}
	expect(
		pages
			.flatMap((page) => page.items)
			.map((item) => item.text)
			.join(' ')
			.match(/word/g),
	).toHaveLength(64);
});

it('keeps wrapped Typst cards in reading order and drops the gap at page breaks', async () => {
	const renderer = new Renderer({ size: [240, 100], margin: 10 });
	const cards = Array.from(
		{ length: 8 },
		(_, i) =>
			new Column([new Text(`Card ${i}`)], {
				width: i % 2 ? 120 : 90,
				padding: 6,
			}),
	);
	renderer.add(
		new Row(cards, { width: 220, columnGap: 10, rowGap: 13, flexWrap: 'wrap' }),
	);
	const { pages } = await extractPdfSnapshot(await renderPdf(renderer));
	expect(pages).toHaveLength(2);
	const rows = pages.map((page) =>
		page.items.filter((item) => item.text.trim()),
	);
	expect(rows.flat().map((item) => item.text)).toEqual(
		cards.map((_, i) => `Card ${i}`),
	);
	for (const items of rows) {
		expect(items.map((item) => item.x)).toEqual([16, 116, 16, 116]);
		expect(items[0].y).toEqual(rows[0][0].y);
		expect(Math.abs(items[2].y - items[0].y)).toBeCloseTo(41.8, 1);
	}
});

it('uses the tallest sibling to align or split a wrapped Typst line after plain cards', async () => {
	for (const before of [0, 72]) {
		const renderer = new Renderer({ size: [240, 150], margin: 10 });
		if (before) renderer.add(new Node({ height: before }));
		renderer.add(
			new Row(
				[
					new Column([new Text('Left')], { width: 100 }),
					new Column([new Text('Right')], { width: 100 }),
					new Column([new Text('A\nB\nC\nD')], { width: 100 }),
					new Text('End', { alignContent: 'end', width: 100 }),
				],
				{ width: 220, gap: 10, flexWrap: 'wrap' },
			),
		);
		const { pages } = await extractPdfSnapshot(await renderPdf(renderer));
		const rows = pages.map((page) =>
			page.items.filter((item) => item.text.trim()),
		);
		expect(
			rows.map((items) => items.map((item) => item.text).join(' ')),
		).toEqual(
			before ? ['Left Right A End', 'B C D'] : ['Left Right A B C D End'],
		);
		expect(rows[0].at(-1)?.y).toBe(rows[0].at(-2)?.y);
	}
});

it('starts a stretched Typst column in the remaining page space', async () => {
	for (const count of [5, 18]) {
		const renderer = new Renderer({ size: [220, 200], margin: 10 });
		const lines = Array.from({ length: count }, (_, i) => `Reading ${i}`);
		renderer.add(new Node({ height: 120 }));
		renderer.add(
			new Row(
				[
					new Column([new Text(lines.join('\n'), { width: 140, flex: 1 })], {
						flex: 1,
					}),
				],
				{ width: 200 },
			),
		);
		const { pages } = await extractPdfSnapshot(await renderPdf(renderer));
		const readings = pages.map((page) =>
			page.items.map((item) => item.text).filter(Boolean),
		);
		expect(readings.flat()).toEqual(lines);
		expect(readings[0]).toEqual(lines.slice(0, 3));
	}
});

it('includes gaps and padding in Typst flex column overflow checks', async () => {
	for (const height of [48, 49]) {
		const renderer = new Renderer();
		renderer.add(
			new Column(
				[
					new Row([new Text('Station')], { flex: 1, alignItems: 'center' }),
					new Text('Reviewed', { flex: 2 }),
				],
				{ height, padding: 5, gap: 5 },
			),
		);
		const { diagnostics } = await renderer.toArrayBuffer();
		// Two 12 pt lines at 1.4 plus 15 pt of spacing need 48.6 pt.
		expect(diagnostics.errors.map((error) => error.code)).toEqual(
			height === 48 ? ['vertical-overflow'] : [],
		);
	}
});

testEngines(
	'$name keeps every line visible when flex content spans pages',
	async ({ engine }) => {
		const lines = Array.from({ length: 40 }, (_, i) => `line-${i + 1}`);
		for (const mode of ['grow', 'auto', 'center', 'minimum']) {
			const renderer = new engine.Renderer({ size: [220, 250], margin: 10 });
			const column = new Column(
				[
					new Text(lines.join('\n'), {
						width: 140,
						borderTopLeftRadius: 10,
						backgroundColor: '#ffeecc',
						border: '1pt solid #000000',
						flex: mode === 'grow' || mode === 'minimum' ? 1 : undefined,
					}),
					new Text('FOOT', { marginTop: mode === 'auto' ? 'auto' : 0 }),
				],
				mode === 'minimum'
					? { width: 180, minHeight: 60 }
					: {
							flex: 1,
							justifyContent: mode === 'center' ? 'center' : 'start',
						},
			);
			renderer.add(
				mode === 'minimum'
					? column
					: new Row([column, new Node({ width: 20, height: 20 })], {
							width: 180,
						}),
			);
			const { pages } = await extractPdfSnapshot(await renderPdf(renderer));
			const items = pages
				.flatMap((p) => p.items)
				.filter((item) => item.text.trim());
			expect(
				items.map((item) => item.text),
				mode,
			).toEqual([...lines, 'FOOT']);
			expect(
				items.every((item) => item.y >= 10 && item.y <= 240),
				mode,
			).toBe(true);
		}
	},
);

testEngines(
	'$name measures a nested row before sharing surplus height',
	async ({ engine }) => {
		const box = { width: 20, height: 20, backgroundColor: '#ff0000' } as const;
		const row = new Row([new Node({ ...box, height: 88 })], {
			flex: 1,
			alignItems: 'center',
		});
		expect(
			await flexBoxes(
				engine,
				new Column([row, new Node({ ...box, flex: 1 })], { height: 140 }),
			),
		).toEqual([
			[0, 8, 20, 88],
			[0, 104, 20, 36],
		]);
		for (const child of [
			new Row([new Node(box)], { width: 60, alignItems: 'center' }),
			new Column([new Node(box)], {
				width: 60,
				minHeight: 100,
				justifyContent: 'center',
			}),
		]) {
			const siblingHeight = child instanceof Row ? 120 : 50;
			expect(
				await flexBoxes(
					engine,
					new Row([child, new Node({ width: 20, height: siblingHeight })], {
						width: 100,
					}),
				),
			).toEqual([[0, child instanceof Row ? 50 : 40, 20, 20]]);
		}
	},
);

testEngines(
	'$name distributes minimum height after reserving a column basis',
	async ({ engine }) => {
		const box = { width: 20, height: 20, backgroundColor: '#ff0000' } as const;
		for (const auto of [false, true]) {
			const column = new Column(
				[
					new Node({ ...box, flexBasis: 60 }),
					new Node({ ...box, marginTop: auto ? 'auto' : 0 }),
				],
				{
					minHeight: 110,
					gap: 10,
					justifyContent: auto ? 'start' : 'space-between',
				},
			);
			expect(await flexBoxes(engine, column)).toEqual([
				[0, 0, 20, 60],
				[0, 90, 20, 20],
			]);
		}
	},
);

testEngines(
	'$name allows a zero-width spacer but rejects collapsed flex text',
	async ({ engine }) => {
		const fixed = new Node({
			width: 180,
			height: 20,
			backgroundColor: '#ff0000',
		});
		const spacer = new Node({ flex: 1 });
		expect(
			await flexBoxes(engine, new Row([fixed, spacer], { width: 180 })),
		).toEqual([[0, 0, 180, 20]]);
		const text = new Text('VISIBLE', { flex: 1 });
		for (const nodes of [
			[fixed, text],
			[text, fixed],
		]) {
			const renderer = new engine.Renderer();
			renderer.add(new Row(nodes, { width: 180 }));
			const { pdf, diagnostics } = await renderer.toArrayBuffer();
			expect(pdf).toBeNull();
			expect(diagnostics.errors[0].code).toBe('horizontal-overflow');
		}
	},
);

testEngines(
	'$name positions contained artwork against the final flex box',
	async ({ engine }) => {
		const renderer = new engine.Renderer({ size: [200, 300], margin: 10 });
		// The 1216 × 192 wordmark fits a 152 pt track at exactly 24 pt high.
		const image = new Image('images/logo.png', {
			flex: 1,
			width: 152,
			height: 24,
			objectPosition: 'bottom',
		});
		renderer.add(
			new Row([image, new Node({ width: 28, height: 80 })], { width: 180 }),
		);
		renderer.add(new Column([image], { width: 152, height: 100 }));
		const {
			operations: { fnArray, argsArray },
		} = await firstPage(new Uint8Array(await renderPdf(renderer)));
		const images = fnArray.flatMap((op, i) =>
			op === OPS.transform && argsArray[i][0] > 1
				? [argsArray[i].map(Math.round)]
				: [],
		);
		expect(images).toEqual([
			[152, 0, 0, 24, 10, 210],
			[152, 0, 0, 24, 10, 110],
		]);
	},
);

it('Typst keeps repeated nested labels flush unless the column specifies a gap', async () => {
	const renderer = new Renderer({ fontSize: 10, margin: 0 });
	for (const gap of [0, 0, 0, 7]) {
		renderer.add(
			new Row(
				[
					new Column([new Text('North'), new Text('South')], {
						flex: 1,
						padding: 3,
						gap,
					}),
				],
				{ width: 120, alignItems: 'start' },
			),
		);
	}
	const { items, text } = await firstPage(
		new Uint8Array(await renderPdf(renderer)),
	);
	expect(text).toEqual(Array(4).fill(['North', 'South']).flat());
	const labels = items.filter((item) => item.str.trim());
	for (const [i, distance] of [14, 20, 14, 20, 14, 20, 21].entries()) {
		expect(labels[i].transform[5] - labels[i + 1].transform[5]).toBeCloseTo(
			distance,
			2,
		);
	}
});

testEngines(
	'$name reserves intrinsic label widths before growing a sibling',
	async ({ engine }) => {
		const label = new Text('WWW iii');
		const renderer = new engine.Renderer();
		const { width } = await renderer.measure(label);
		const row = new Row(
			[
				label,
				new Node({ flex: 1, height: 25, backgroundColor: '#ff0000' }),
				label,
			],
			{ width: 300, gap: 12 },
		);
		const [[x, , w]] = await flexBoxes(engine, row);
		expect(Math.abs(x - width - 12)).toBeLessThan(1);
		expect(Math.abs(w - (276 - 2 * width))).toBeLessThan(1);
	},
);

it('keeps Typst intrinsic rows on the same baselines when a link requires the full cell height', async () => {
	const text =
		'Alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu';
	async function positions(href?: string) {
		const renderer = new Renderer({ size: [240, 280], margin: 10 });
		renderer.add(
			new Node({ height: 240 }),
			new Row([new Text('Label'), new Text(text, { flex: 1, href })], {
				gap: 10,
			}),
		);
		const { pages } = await extractPdfSnapshot(await renderPdf(renderer));
		return pages.map(({ items }) =>
			items
				.filter((item) => item.text.trim())
				.map(({ text, x, y }) => ({ text, x, y })),
		);
	}
	const plain = await positions();
	expect(plain).toHaveLength(2);
	expect(plain[0][0].text).toBe('Label');
	expect(
		plain
			.flat()
			.slice(1)
			.map((item) => item.text.trim())
			.join(' '),
	).toBe(text);
	expect(await positions('https://example.org/')).toEqual(plain);
});

it('matches Typst paragraph widths for shaped labels before a flexible sibling', async () => {
	const renderer = new Renderer({ margin: 0 });
	for (const [label, settings] of [
		['AV office ffi', { fontWeight: 'bold', fontStyle: 'italic' }],
		['13.5 m', { fontStyle: 'italic' }],
		['Überblick', { fontWeight: 'bold' }],
	] as const) {
		for (const fontFamily of [undefined, 'Source Sans 3']) {
			renderer.add(
				new Row(
					[
						new Text(label, { ...settings, fontFamily, fontSize: 15 }),
						new Text('Marker', { flex: 1 }),
					],
					{ gap: 7 },
				),
			);
		}
	}
	const { pages } = await extractPdfSnapshot(await renderPdf(renderer));
	const markers = pages[0].items.filter((item) => item.text === 'Marker');
	expect(markers).toHaveLength(6);
	for (const i of [0, 2, 4])
		expect(markers[i].x).toBeCloseTo(markers[i + 1].x, 2);
});

testEngines(
	'$name aligns child boxes without moving text inside them',
	async ({ engine }) => {
		const renderer = new engine.Renderer({ margin: 0 });
		const child = new Text('Child', { height: 30, width: 80 });
		renderer.add(
			new Page([child]),
			new Page([child], { minHeight: 110, justifyContent: 'end' }),
			new Page([
				new Column([child], { minHeight: 110, justifyContent: 'center' }),
			]),
			new Page([new Row([child], { minHeight: 110, alignItems: 'end' })]),
		);
		const { pages } = await extractPdfSnapshot(await renderPdf(renderer));
		const [start, end, center, row] = pages.map((page) => page.items[0].y);
		expect(start - end).toBeCloseTo(80, 1);
		expect(start - center).toBeCloseTo(40, 1);
		expect(start - row).toBeCloseTo(80, 1);
	},
);

testEngines(
	'$name honors minimum heights when centering on either axis',
	async ({ engine }) => {
		const child = new Node({
			height: 20,
			width: 50,
			backgroundColor: '#ff0000',
		});
		const settings = {
			width: 150,
			minHeight: 80,
			alignItems: 'center',
			justifyContent: 'center',
		} as const;
		for (const node of [
			new Row([child], settings),
			new Column([child], settings),
		]) {
			expect(await flexBoxes(engine, node)).toEqual([[50, 30, 50, 20]]);
		}
	},
);

testEngines(
	'$name rejects invalid growth factors and overflowing bases',
	async ({ engine }) => {
		for (const [settings, code] of [
			[{ flexGrow: -1 }, 'invalid-geometry'],
			[{ flexBasis: 140 }, 'horizontal-overflow'],
		] as const) {
			const renderer = new engine.Renderer();
			renderer.add(
				new Row([new Node({ ...settings, height: 10 })], { width: 100 }),
			);
			const { pdf, diagnostics } = await renderer.toUint8Array();
			expect(pdf).toBeNull();
			expect(diagnostics.errors[0].code).toBe(code);
		}
	},
);

testEngines(
	'$name resolves bases, weights, caps and gaps per wrapped line',
	async ({ engine }) => {
		const box = (settings: NodeSettings) =>
			new Node({ backgroundColor: '#ff0000', height: 20, ...settings });
		const row = new Row(
			[
				box({ width: 40 }),
				box({ flexBasis: '1in', flexGrow: 1 }),
				box({ flex: 2, flexBasis: 48 }),
				box({ flex: 1, flexBasis: 160, maxWidth: 170 }),
				box({ flex: 1, flexBasis: 60 }),
			],
			{ width: 300, padding: 10, gap: 10, flexWrap: 'wrap' },
		);
		expect(await flexBoxes(engine, row)).toEqual([
			[10, 10, 40, 20],
			[60, 10, 105, 20],
			[175, 10, 115, 20],
			[10, 40, 170, 20],
			[190, 40, 100, 20],
		]);
	},
);

testEngines(
	'$name positions children on both axes inside padded boxes',
	async ({ engine }) => {
		const box = { width: 30, height: 20, backgroundColor: '#ff0000' } as const;
		const row = new Row(
			[new Node(box), new Node({ ...box, alignSelf: 'end' })],
			{
				width: 200,
				height: 100,
				gap: 10,
				padding: 10,
				justifyContent: 'center',
				alignItems: 'center',
			},
		);
		expect(await flexBoxes(engine, row)).toEqual([
			[65, 40, 30, 20],
			[105, 70, 30, 20],
		]);
		const col = new Column(
			[new Node(box), new Node({ ...box, alignSelf: 'end' })],
			{
				width: 200,
				height: 100,
				gap: 10,
				padding: 10,
				justifyContent: 'end',
				alignItems: 'center',
			},
		);
		expect(await flexBoxes(engine, col)).toEqual([
			[85, 40, 30, 20],
			[160, 70, 30, 20],
		]);
	},
);

testEngines(
	'$name grows a nested column to a taller sibling and pins its footer',
	async ({ engine }) => {
		const card = new Column(
			[
				new Node({ height: 20 }),
				new Column(
					[
						new Node({ height: 10 }),
						new Node({
							height: 20,
							marginTop: 'auto',
							backgroundColor: '#ff0000',
						}),
					],
					{ flex: 1, padding: 5, alignItems: 'stretch' },
				),
			],
			{ flex: 1, gap: 10, alignItems: 'stretch' },
		);
		const row = new Row([card, new Node({ width: 80, height: 150 })], {
			width: 300,
			gap: 20,
		});
		expect(await flexBoxes(engine, row)).toEqual([[5, 125, 190, 20]]);
	},
);

it('aligns a single fitted Typst label within the padded height of a flex row', async () => {
	const renderer = new Renderer({ margin: 0, size: [300, 200] });
	const label = new Text('Station', { fontSize: 12 });
	const { height } = await renderer.measure(label);
	const rows = (['start', 'center', 'end'] as const).map(
		(alignItems) =>
			new Row([new Text('Station', { fontSize: 12 })], {
				flex: 1,
				paddingTop: 9,
				paddingBottom: 3,
				alignItems,
			}),
	);
	renderer.add(new Column(rows, { height: 180 }));
	const { items } = await firstPage(new Uint8Array(await renderPdf(renderer)));
	const positions = items
		.filter((item) => item.str === 'Station')
		.map((item) => item.transform[5]);
	expect(positions).toHaveLength(3);
	// Each 60 pt row leaves 48 pt between its top and bottom padding.
	expect(positions[0] - positions[1]).toBeCloseTo(60 + (48 - height) / 2, 2);
	expect(positions[0] - positions[2]).toBeCloseTo(120 + 48 - height, 2);
});

it('shares Typst flex surplus after measuring a fitted label and a multiline sibling', async () => {
	const column = new Column(
		[
			new Row([new Text('Station')], {
				flex: 1,
				paddingTop: 12,
				alignItems: 'center',
				backgroundColor: '#ff0000',
			}),
			new Text('First\nSecond', {
				flex: 2,
				width: 120,
				backgroundColor: '#ff0000',
			}),
		],
		{ width: 120, height: 120 },
	);
	// The first item keeps its padding before the remaining space is split 1:2.
	expect(await flexBoxes(typst, column)).toEqual([
		[0, 0, 120, 48],
		[0, 48, 120, 72],
	]);
});

testEngines(
	'$name shares vertical surplus after bases and gaps',
	async ({ engine }) => {
		for (const size of [{ height: 180 }, { minHeight: 180 }]) {
			const col = new Column(
				[
					new Node({ flex: 1, flexBasis: 30, backgroundColor: '#ff0000' }),
					new Node({ flex: 2, backgroundColor: '#ff0000' }),
				],
				{ width: 120, ...size, gap: 10, padding: 10 },
			);
			expect(await flexBoxes(engine, col)).toEqual([
				[10, 10, 100, 70],
				[10, 90, 100, 80],
			]);
		}
	},
);

testEngines(
	'$name lets children override row stretching in either direction',
	async ({ engine }) => {
		const renderer = new engine.Renderer();
		for (const alignItems of [undefined, 'start'] as const) {
			const row = new Row({ width: 160, alignItems });
			for (const alignSelf of ['auto', 'start', 'stretch'] as const) {
				row.add(
					new Node({
						width: 40,
						height: 14,
						alignSelf,
						backgroundColor: '#ff0000',
					}),
				);
			}
			row.add(new Node({ width: 40, height: 50 }));
			renderer.add(row);
		}
		const { operations } = await firstPage(
			new Uint8Array(await renderPdf(renderer)),
		);
		const boxes = pdfFills(operations)
			.filter(({ color }) => color === '#ff0000')
			.sort((a, b) => b.bounds[3] - a.bounds[3] || a.bounds[0] - b.bounds[0]);
		expect(
			boxes.map(({ bounds }) => Math.round(bounds[3] - bounds[1])),
		).toEqual([50, 14, 50, 14, 14, 50]);
	},
);

testEngines(
	'$name shares free column space between auto margins inside padding',
	async ({ engine }) => {
		const renderer = new engine.Renderer();
		for (const height of [140, undefined]) {
			const column = new Column({
				width: 100,
				height,
				paddingTop: 8,
				paddingBottom: 12,
			});
			for (const marginTop of [0, 'auto', 'auto'] as const) {
				column.add(
					new Node({
						width: 40,
						height: 20,
						marginTop,
						backgroundColor: '#ff0000',
					}),
				);
			}
			renderer.add(column);
		}
		const { operations } = await firstPage(
			new Uint8Array(await renderPdf(renderer)),
		);
		const tops = pdfFills(operations)
			.filter(({ color }) => color === '#ff0000')
			.map(({ bounds }) => Math.round(renderer.pageHeight - bounds[3]));
		expect(tops).toEqual([44, 94, 144, 184, 204, 224]);
	},
);
