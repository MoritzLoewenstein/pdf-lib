import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import {
	Column,
	type ColumnSettings,
	Delta,
	H1,
	Image,
	Node,
	OrderedList,
	Page,
	PageBreak,
	type PageSize,
	Row,
	Text,
	UnorderedList,
} from '../index.ts';
import * as jspdf from '../jspdf.ts';
import * as typst from '../typst.ts';
import { extractPdfSnapshot } from './regression/extract-pdf-snapshot.ts';

it('Typst checks nested column contents and the tallest fixed track independently', async () => {
	for (const height of [60, 61, 90]) {
		const chart = new Row(
			[
				new Column([new Text('A')], { flex: 1, height: 40 }),
				new Column(
					[
						new Text('B', { height: 30, marginTop: 'auto', marginBottom: 4 }),
						new Text('C', { height: 20, marginTop: 5 }),
					],
					{ flex: 1, height, alignItems: 'stretch', gap: 2, padding: 2 },
				),
			],
			{ width: 180, alignItems: 'start', paddingTop: 5, paddingBottom: 6 },
		);
		const { pdf, diagnostics } = await new typst.Renderer({
			size: [200, 120],
			margin: 10,
		})
			.add(new Page([chart]))
			.toUint8Array();
		if (height === 61) {
			assert(pdf, JSON.stringify(diagnostics.errors));
		} else {
			expect(pdf).toBeNull();
			expect(diagnostics.errors).toContainEqual(
				expect.objectContaining({
					code: 'vertical-overflow',
					path:
						height === 60
							? 'explicitPage[1].children[0].children[1]'
							: 'explicitPage[1]',
				}),
			);
		}
	}
});

it('jsPDF wraps a vertical footer using the explicit sheet height before painting', async () => {
	const renderer = new jspdf.Renderer({ size: [300, 800], margin: 20 });
	const label = 'ABCDE '.repeat(9).trim();
	renderer.setFooter(() => new Text(label, { writingMode: 'sideways-lr' }));
	for (let i = 0; i < 2; i++)
		renderer.addPage(new Text('Body'), { size: [300, 300] });
	const { pdf, diagnostics } = await renderer.toArrayBuffer();
	assert(pdf, JSON.stringify(diagnostics.errors));
	const { pages } = await extractPdfSnapshot(pdf);
	for (const { items } of pages) {
		const lines = items.slice(1);
		expect(lines).toHaveLength(2);
		expect(lines.map(({ text }) => text).join(' ')).toBe(label);
	}
});

for (const [backend, engine] of [
	['jsPDF', jspdf],
	['Typst', typst],
] as const) {
	it(`${backend} rejects lists with no room for their markers or text`, async () => {
		for (const node of [
			new OrderedList(['Item'], { width: 100 }),
			new OrderedList(
				['A', new UnorderedList(['Child'], { paddingLeft: 150 })],
				{ width: 100, paddingLeft: 0 },
			),
			new OrderedList(['W'], { width: 16, paddingLeft: 0 }),
			new Delta([{ insert: 'Item\n', attributes: { list: 'bullet' } }], {
				width: 100,
				unorderedList: { paddingLeft: 150 },
			}),
		]) {
			const renderer = new engine.Renderer({
				orderedList: { paddingLeft: 150 },
			});
			const { pdf, diagnostics } = await renderer.add(node).toUint8Array();
			expect(pdf).toBeNull();
			expect(diagnostics.errors[0].code).toBe('horizontal-overflow');
		}
		const fits = new engine.Renderer().add(
			new OrderedList(['i'], { width: 19 }),
		);
		expect((await fits.toUint8Array()).diagnostics.errors).toEqual([]);
	});

	it(`${backend} validates list defaults and overrides`, async () => {
		for (const style of [{ paddingLeft: -30 }, { gap: NaN }]) {
			expect(() => new engine.Renderer({ orderedList: style })).toThrow(
				/orderedList/,
			);
			const node = new Delta(
				[{ insert: 'Item\n', attributes: { list: 'bullet' } }],
				{ unorderedList: style },
			);
			const renderer = new engine.Renderer();
			await expect(renderer.measure(node)).rejects.toThrow(/unorderedList/);
			const { pdf, diagnostics } = await renderer.add(node).toUint8Array();
			expect(pdf).toBeNull();
			expect(diagnostics.errors[0].code).toBe('invalid-geometry');
		}
	});

	it(`${backend} rejects invalid heading sizes before applying defaults`, async () => {
		for (const fontSize of [-5, 0, NaN, Infinity]) {
			for (const node of [
				new H1('Bad', { fontSize }),
				new Delta([{ insert: 'Bad\n', attributes: { header: 1 } }], {
					headings: { 1: { fontSize } },
				}),
			]) {
				const renderer = new engine.Renderer();
				await expect(renderer.measure(node)).rejects.toThrow(/fontSize/);
				const { pdf, diagnostics } = await renderer.add(node).toUint8Array();
				expect(pdf).toBeNull();
				expect(diagnostics.errors[0].code).toBe('invalid-geometry');
			}
		}
	});

	it(`${backend} validates nested lists at their authored indices before layout`, async () => {
		const list = new OrderedList([
			'One',
			new UnorderedList([]),
			new UnorderedList([
				'A',
				new OrderedList(['B'], {
					fontFamily: 'Missing',
					lineHeight: 0,
					paddingLeft: -1,
				}),
			]),
		]);
		const renderer = new engine.Renderer();
		await expect(renderer.measure(list)).rejects.toThrow(/Missing/);
		const { pdf, diagnostics } = await renderer.add(list).toUint8Array();
		expect(pdf).toBeNull();
		const path = 'body[0].items[2].items[1]';
		expect(diagnostics.errors).toEqual(
			expect.arrayContaining([
				expect.objectContaining({ path, code: 'missing-font-family' }),
				expect.objectContaining({
					path,
					code: 'invalid-geometry',
					message: expect.stringContaining('lineHeight'),
				}),
				expect.objectContaining({
					path,
					code: 'invalid-geometry',
					message: expect.stringContaining('paddingLeft'),
				}),
			]),
		);
	});

	it(`${backend} checks actual glyph widths when maxWidth exceeds the page`, async () => {
		for (const glyph of ['i', 'W']) {
			const renderer = new engine.Renderer();
			renderer.add(
				new Text(glyph.repeat(100), {
					maxWidth: 900,
				}),
			);
			const { pdf, diagnostics } = await renderer.toArrayBuffer();
			expect(diagnostics.errors.map(({ code }) => code)).toEqual(
				glyph === 'i' ? [] : ['horizontal-overflow'],
			);
			expect(Boolean(pdf)).toBe(glyph === 'i');
		}
	});

	it(`${backend} keeps wrapped left-aligned text at the column edge in RTL documents`, async () => {
		const renderer = new engine.Renderer({ lang: 'ar' });
		const column = new Column({ width: 100 });
		column.add(new Text('Anchor', { width: 100, textAlign: 'left' }));
		column.add(
			new Text('Wrapped words in a narrow column', {
				textAlign: 'left',
			}),
		);
		renderer.add(column);
		const { pdf, diagnostics } = await renderer.toArrayBuffer();
		assert(pdf, JSON.stringify(diagnostics.errors));
		const { pages } = await extractPdfSnapshot(pdf);
		const items = pages[0].items.filter(({ text }) => text.trim());
		expect(items.length).toBeGreaterThan(2);
		expect(items[1].x).toBeCloseTo(items[0].x, 1);
	});

	it(`${backend} returns a byte view of the same in-flight PDF`, async () => {
		const renderer = new engine.Renderer();
		renderer.add(new Text('Hello'));
		const [bytes, buffer] = await Promise.all([
			renderer.toUint8Array(),
			renderer.toArrayBuffer(),
		]);
		assert(bytes.pdf instanceof Uint8Array);
		expect(bytes.pdf.buffer).toBe(buffer.pdf);
		expect(bytes.diagnostics).toBe(buffer.diagnostics);
		expect(bytes.totalPages).toBe(1);
		expect(buffer.totalPages).toBe(1);
		expect(bytes.metrics).toBe(buffer.metrics);
		expect(bytes.metrics.layoutMs).toBeGreaterThan(0);
		expect(bytes.metrics.exportMs).toBeGreaterThan(0);
		expect(bytes.metrics.layoutMs + bytes.metrics.exportMs).toBeCloseTo(
			bytes.metrics.durationMs,
		);
		if (backend === 'Typst')
			expect(bytes.metrics.exportMs).toBe(bytes.metrics.typstExportMs);
		expect(bytes.metrics.renderPasses).toBe(1);
		if (backend === 'Typst')
			expect(bytes.metrics.typstCompilerCalls).toBeGreaterThanOrEqual(1);
		else expect(bytes.metrics).not.toHaveProperty('typstCompilerCalls');
		expect(new TextDecoder().decode(bytes.pdf.subarray(0, 5))).toBe('%PDF-');
		expect(new Blob([bytes.pdf]).size).toBe(buffer.pdf?.byteLength);
	});

	if (backend === 'jsPDF')
		it(`${backend} records the failed pass when a page factory throws`, async () => {
			const renderer = new engine.Renderer();
			renderer.addPage(() => {
				throw new Error('Page factory failed');
			});
			const { pdf, diagnostics, metrics } = await renderer.toArrayBuffer();
			expect(pdf).toBeNull();
			expect(diagnostics.errors[0].message).toContain('Page factory failed');
			expect(metrics.exportMs).toBe(0);
			expect(metrics.layoutMs).toBe(metrics.durationMs);
			expect(metrics.renderPasses).toBe(1);
			expect(metrics.passes).toEqual([
				{ durationMs: expect.any(Number), reasons: [] },
			]);
		});

	it(`${backend} fragments Text by default without losing lines, and rejects avoid for the same text`, async () => {
		const lines = Array.from({ length: 85 }, (_, i) => `Line ${i + 1}`);
		for (const breakInside of [undefined, 'avoid'] as const) {
			const renderer = new engine.Renderer();
			renderer.add(new Text(lines.join('\n'), { breakInside }));
			const { pdf, diagnostics, totalPages, metrics } =
				await renderer.toArrayBuffer();
			expect(metrics.renderPasses).toBe(1);
			expect(metrics.passes).toHaveLength(1);
			expect(metrics.passes[0].reasons).toEqual([]);
			expect(metrics.passes[0].durationMs).toBeGreaterThanOrEqual(0);
			expect(metrics.passes[0].durationMs).toBeLessThanOrEqual(
				metrics.durationMs,
			);
			if (breakInside === 'avoid') {
				expect(pdf).toBeNull();
				expect(totalPages).toBeNull();
				expect(diagnostics.errors).toMatchObject([
					{ code: 'vertical-overflow' },
				]);
			} else {
				assert(pdf, JSON.stringify(diagnostics.errors));
				const { pages } = await extractPdfSnapshot(pdf);
				expect(pages.length).toBeGreaterThan(1);
				expect(totalPages).toBe(pages.length);
				expect(
					pages.flatMap(({ items }) =>
						items.map(({ text }) => text).filter(Boolean),
					),
				).toEqual(lines);
			}
		}
	});

	it(`${backend} starts and ends each Page on its own sheet and uses its size for the width cap`, async () => {
		const renderer = new engine.Renderer({
			size: 'a4 landscape',
			marginLeft: 24,
			marginRight: 48,
		});
		renderer.add(new Text('BEFORE'));
		for (const size of [undefined, 'landscape letter'] as const) {
			const page = new Page({ size });
			const outer = new Column({ width: 1000, breakInside: 'avoid' });
			const inner = new Column({ width: 1000 });
			inner.add(
				new Text(size ?? 'inherited', {
					width: 1000,
					textAlign: 'right',
				}),
			);
			outer.add(inner);
			page.add(outer);
			renderer.add(page);
		}
		renderer.add(new Text('AFTER'));
		const { pdf, diagnostics } = await renderer.toArrayBuffer();
		assert(pdf, JSON.stringify(diagnostics.errors));
		const { pages } = await extractPdfSnapshot(pdf);
		expect(
			pages.map(({ width, height, items }) => [width > height, items[0]?.text]),
		).toEqual([
			[true, 'BEFORE'],
			[true, 'inherited'],
			[true, 'landscape letter'],
			[true, 'AFTER'],
		]);
		expect(pages[2].width).toBeCloseTo(792, 1);
		expect(pages[2].height).toBeCloseTo(612, 1);
		for (const {
			width,
			items: [title],
		} of pages.slice(1, 3))
			expect(width - title.x - title.width).toBeCloseTo(48, 0);
	});

	it(`${backend} rejects invalid page sizes before rendering`, () => {
		for (const size of [
			'unknown',
			'letter legal',
			'10% 20%',
			[0, 100],
			[14_401, 100],
		]) {
			expect(() => new engine.Renderer({ size: size as PageSize })).toThrow(
				RangeError,
			);
		}
		const renderer = new engine.Renderer();
		expect(() =>
			renderer.addPage(new Node(), {
				size: [100, -5],
			}),
		).toThrow(RangeError);
	});

	it(`${backend} rejects aggregate overflow and forced breaks on a Page, and rejects nested Page`, async () => {
		for (const reason of [
			'vertical-overflow',
			'invalid-page-break',
			'invalid-nesting',
		]) {
			const renderer = new engine.Renderer();
			const page = new Page({
				size: 'a4 landscape',
			});
			if (reason === 'vertical-overflow') {
				page.add(
					...['FIRST', 'SECOND'].map(
						(text) => new Text(text, { height: '100mm' }),
					),
				);
			} else if (reason === 'invalid-page-break') {
				page.add(new PageBreak());
			} else {
				page.add(new Column().add(new Page()));
			}
			if (reason === 'vertical-overflow')
				await expect(renderer.measure(page)).resolves.toMatchObject({
					height: expect.any(Number),
				});
			else await expect(renderer.measure(page)).rejects.toThrow();
			renderer.add(page);
			const { pdf, diagnostics } = await renderer.toArrayBuffer();
			expect(pdf).toBeNull();
			expect(diagnostics.errors).toMatchObject([
				{ code: reason, path: expect.stringContaining('explicitPage') },
			]);
		}
	});

	it(`${backend} wraps both fixed and fit-content text at maxWidth in the resulting PDF`, async () => {
		const renderer = new engine.Renderer({ marginLeft: 24 });
		for (const width of [200, 'fit-content'] as const) {
			renderer.add(
				new Text('ALPHA BRAVO CHARLIE DELTA', {
					width,
					maxWidth: 80,
					paddingLeft: 5,
					paddingRight: 23,
				}),
			);
		}
		const { pdf, diagnostics } = await renderer.toArrayBuffer();
		assert(pdf, JSON.stringify(diagnostics.errors));
		const { pages } = await extractPdfSnapshot(pdf);
		expect(pages).toHaveLength(1);
		const lines = pages[0].items.filter(({ text }) => text.trim());
		expect(lines.length).toBeGreaterThanOrEqual(4);
		for (const { x, width } of lines) {
			expect(x).toBeCloseTo(29, 0);
			expect(x + width).toBeLessThanOrEqual(81.5);
		}
		expect(lines.map(({ text }) => text.trim()).join(' ')).toBe(
			'ALPHA BRAVO CHARLIE DELTA ALPHA BRAVO CHARLIE DELTA',
		);
	});

	it(`${backend} respects asymmetric padding on all four sides of a text box`, async () => {
		const renderer = new engine.Renderer({ marginLeft: 24 });
		const box = {
			width: 130,
			height: 84,
			paddingLeft: 7,
			paddingRight: 23,
		};
		renderer.add(new Text('LEFT', { ...box, paddingTop: 9 }));
		renderer.add(
			new Text('RIGHT', {
				...box,
				paddingBottom: 27,
				textAlign: 'right',
				alignContent: 'end',
			}),
		);
		const { pdf, diagnostics } = await renderer.toArrayBuffer();
		assert(pdf, JSON.stringify(diagnostics.errors));
		const {
			pages: [{ height, items }],
		} = await extractPdfSnapshot(pdf);
		const left = items.find(({ text }) => text === 'LEFT');
		const right = items.find(({ text }) => text === 'RIGHT');
		assert(left && right);
		expect(left.x).toBeCloseTo(31, 0);
		expect(right.x + right.width).toBeCloseTo(131, 0);
		// Allow for the ascent/descent between the content edge and baseline.
		expect(height - left.y - (36 + 9)).toBeGreaterThan(0);
		expect(height - left.y - (36 + 9)).toBeLessThan(18);
		expect(36 + 2 * 84 - 27 - (height - right.y)).toBeGreaterThan(0);
		expect(36 + 2 * 84 - 27 - (height - right.y)).toBeLessThan(18);
	});

	it(`${backend} reports row widths including insets, padding and gaps and returns no PDF on overflow`, async () => {
		const renderer = new engine.Renderer({ marginLeft: 51, marginRight: 29 });
		const row = new Row({
			width: 120,
			paddingLeft: 7,
			paddingRight: 7,
			columnGap: 12,
		});
		row.add(new Node({ width: 38 }), new Node({ width: 57 }));
		renderer.add(row);
		renderer.add(
			new Row({
				width: renderer.contentWidth + 1,
				maxWidth: renderer.contentWidth + 1,
				flexWrap: 'wrap',
			}),
		);
		const { pdf, diagnostics } = await renderer.toUint8Array();
		expect(pdf).toBeNull();
		expect(diagnostics.errors).toMatchObject([
			{
				code: 'horizontal-overflow',
				message: expect.stringContaining('107.00 units; inner width is 106.00'),
			},
			{ code: 'horizontal-overflow' },
		]);
	});

	it(`${backend} accepts auto Row and Column inside avoid, but doesn't silently fragment them`, async () => {
		type Container = new (settings: ColumnSettings) => Row | Column;
		const pairs: [Container, Container][] = [
			[Row, Column],
			[Column, Row],
		];
		for (const [Outer, Middle] of pairs) {
			for (const height of [20, 300]) {
				const renderer = new engine.Renderer();
				const inner = new Outer({ width: 100 }).add(
					new Text('Nested', {
						width: 80,
						minHeight: `${height}mm`,
					}),
				);
				const middle = new Middle({ width: 110 }).add(inner);
				renderer.add(
					new Outer({ width: 120, breakInside: 'avoid' }).add(middle),
				);
				const { pdf, diagnostics } = await renderer.toArrayBuffer();
				if (height === 20) {
					assert(pdf, JSON.stringify(diagnostics.errors));
					const { pages } = await extractPdfSnapshot(pdf);
					expect(pages).toHaveLength(1);
					expect(pages[0].items[0]?.text).toBe('Nested');
				} else {
					expect(pdf).toBeNull();
					expect(diagnostics.errors.length).toBeGreaterThan(0);
					expect(
						diagnostics.errors.every(
							({ code }) => code === 'vertical-overflow',
						),
					).toBe(true);
				}
			}
		}
	});

	it(`${backend} rejects an indivisible oversized line in otherwise breakable Text`, async () => {
		const renderer = new engine.Renderer();
		renderer.add(
			new Text('I', {
				width: 300,
				fontSize: 1000,
			}),
		);
		const { pdf, diagnostics } = await renderer.toArrayBuffer();
		expect(pdf).toBeNull();
		expect(diagnostics.errors).toMatchObject([
			{ code: 'vertical-overflow', path: expect.stringContaining('body') },
		]);
	});

	it(`${backend} diagnoses a cycle without rejecting repeated siblings`, async () => {
		const renderer = new engine.Renderer();
		const root = new Column();
		root.add(new Row().add(root));
		renderer.add(root);
		const { pdf, diagnostics } = await renderer.toArrayBuffer();
		expect(pdf).toBeNull();
		expect(diagnostics.errors).toMatchObject([
			{
				code: 'invalid-nesting',
			},
		]);
	});

	it(`${backend} diagnoses invalid box and page geometry rather than producing a PDF`, async () => {
		for (const [options, settings, message] of [
			[{}, { maxWidth: NaN }, 'maxWidth'],
			[{}, { paddingRight: -2 }, 'paddingRight'],
			[{}, { borderRadius: '-2pt' }, 'borderRadius'],
			[{}, { borderBottomLeftRadius: '-2px' }, 'borderBottomLeftRadius'],
			[
				{},
				{ width: 40, paddingLeft: 15, paddingRight: 26 },
				'horizontal padding',
			],
			[
				{ marginTop: 450, marginBottom: 450 },
				{},
				'positive body width and height',
			],
		] as const) {
			const renderer = new engine.Renderer(options);
			renderer.add(
				new Column({
					...settings,
					minHeight: 10,
				}),
			);
			const { pdf, diagnostics } = await renderer.toArrayBuffer();
			expect(pdf).toBeNull();
			expect(diagnostics.errors).toMatchObject([
				{ code: 'invalid-geometry', message: expect.stringContaining(message) },
			]);
		}
	});

	it(`${backend} auto-reserves space for static decorations and rejects inadequate explicit slots`, async () => {
		for (const slot of [undefined, 'header', 'footer'] as const) {
			const renderer = new engine.Renderer();
			renderer.setHeader(
				new Text('HEADER1\nHEADER2', {
					width: 150,
					fontSize: 24,
				}),
				{ height: slot === 'header' ? 5 : undefined },
			);
			if (!slot) renderer.add(new Text('BODY'));
			renderer.setFooter(
				new Text('FOOTER1\nFOOTER2', {
					width: 150,
					fontSize: 24,
				}),
				{ height: slot === 'footer' ? 5 : undefined },
			);
			const { pdf, diagnostics } = await renderer.toArrayBuffer();
			if (slot) {
				expect(pdf).toBeNull();
				expect(diagnostics.errors).toMatchObject([
					{ code: 'vertical-overflow', path: slot },
				]);
			} else {
				assert(pdf, JSON.stringify(diagnostics.errors));
				const {
					pages: [{ items }],
				} = await extractPdfSnapshot(pdf);
				const baseline = (label: string) => {
					const item = items.find(({ text }) => text === label);
					assert(item, label);
					return item.y;
				};
				expect(baseline('HEADER2')).toBeGreaterThan(baseline('BODY'));
				expect(baseline('BODY')).toBeGreaterThan(baseline('FOOTER1'));
			}
		}
	});

	if (backend === 'jsPDF') {
		it(`${backend} detects and renders a footer that wraps only on page 10 of 10`, async () => {
			for (const height of [undefined, 20, 45]) {
				// 60 pt fits "Seite 9 / 10" but not "Seite 10 / 10".
				const renderer = new jspdf.Renderer({
					size: [100, 400],
					marginLeft: 20,
					marginRight: 20,
				});
				renderer.setFooter(
					({ pageNumber, totalPages }) =>
						new Text(`Seite ${pageNumber} / ${totalPages}`, { fontSize: 12 }),
					{ height },
				);
				for (let i = 0; i < 10; i++) {
					if (i) renderer.add(new PageBreak());
					renderer.add(new Text('Body'));
				}
				const { pdf, diagnostics } = await renderer.toArrayBuffer();
				if (height === 20) {
					expect(pdf).toBeNull();
					expect(diagnostics.errors).toMatchObject([
						{ code: 'vertical-overflow', path: 'footer[10]' },
					]);
					continue;
				}
				assert(pdf, JSON.stringify(diagnostics.errors));
				const { pages } = await extractPdfSnapshot(pdf);
				expect(pages).toHaveLength(10);
				expect(pages[8].items.at(-1)?.text).toBe('Seite 9 / 10');
				const [first, second] = pages[9].items.slice(-2);
				expect(first.text).toBe('Seite 10 /');
				expect(second.text).toBe('10');
				expect(first.y).toBeGreaterThan(second.y);
			}
		});

		it(`${backend} repaginates flow and updates all page numbers when the second footer grows`, async () => {
			const renderer = new engine.Renderer({
				size: [200, 260],
				marginTop: 20,
				marginBottom: 20,
			});
			renderer.setFooter(
				({ pageNumber, totalPages }) =>
					new Text(`${pageNumber}/${totalPages}`, {
						height: pageNumber === 2 ? 50 : 20,
					}),
			);
			// Two blocks fit in 188 pt, only one in 158 pt.
			for (const label of ['A', 'B', 'C'])
				renderer.add(new Text(label, { height: 90 }));
			const { pdf, diagnostics, metrics, totalPages } =
				await renderer.toArrayBuffer();
			assert(pdf, JSON.stringify(diagnostics.errors));
			expect(metrics.renderPasses).toBe(2);
			expect(metrics.passes.map(({ reasons }) => reasons)).toEqual([
				[
					{
						type: 'footer-height',
						pageNumber: 2,
						previousHeight: 20,
						requiredHeight: 50,
					},
				],
				[],
			]);
			expect(totalPages).toBe(3);
			const { pages } = await extractPdfSnapshot(pdf);
			expect(
				pages.map(({ items }) =>
					items.map((item) => item.text).filter(Boolean),
				),
			).toEqual([
				['A', '1/3'],
				['B', '2/3'],
				['C', '3/3'],
			]);
		});

		it(`${backend} splits a previously fitting paragraph when a later footer grows`, async () => {
			const renderer = new engine.Renderer({ size: [180, 200], margin: 20 });
			const paragraph = 'Alpha Bravo Charlie '.repeat(7).trim();
			renderer.setFooter(
				({ pageNumber, totalPages }) =>
					new Text(`F${pageNumber}/${totalPages}`, {
						height: pageNumber === 2 ? 80 : 20,
					}),
			);
			renderer.add(new Text(paragraph), new PageBreak(), new Text('End'));
			const { pdf, diagnostics } = await renderer.toArrayBuffer();
			assert(pdf, JSON.stringify(diagnostics.errors));
			const { pages } = await extractPdfSnapshot(pdf);
			const lines = pages.map(({ items }) =>
				items.map((item) => item.text).filter(Boolean),
			);
			expect(lines.map((page) => page.pop())).toEqual(['F1/3', 'F2/3', 'F3/3']);
			expect(lines[1].length).toBeGreaterThan(0);
			expect([...lines[0], ...lines[1]].join(' ')).toBe(paragraph);
			expect(lines[2]).toEqual(['End']);
		});

		it(`${backend} shares the tallest dynamic footer only across identical page dimensions`, async () => {
			const renderer = new engine.Renderer({ size: [300, 400], margin: 20 });
			const heights = [40, 20, 20, 60];
			renderer.setFooter(
				({ pageNumber }) =>
					new Text('Footer', { height: heights[pageNumber - 1] }),
			);
			for (const size of [
				[200, 400],
				[300, 400],
				[200, 500],
				[200, 400],
			] as const)
				renderer.addPage(() => new Text(String(renderer.contentHeight)), {
					size,
				});
			const { pdf, diagnostics } = await renderer.toArrayBuffer();
			assert(pdf, JSON.stringify(diagnostics.errors));
			const { pages } = await extractPdfSnapshot(pdf);
			expect(
				pages.map(({ items }) => items.find((item) => item.text)?.text),
			).toEqual(['288', '328', '428', '288']);
		});

		it(`${backend} counts flow pages when the provisional footer leaves too little space`, async () => {
			const renderer = new engine.Renderer({ size: [200, 300], margin: 20 });
			renderer.setFooter(
				({ totalPages }) =>
					new Text(`Pages ${totalPages}`, {
						height: totalPages === 1 ? 240 : 20,
					}),
			);
			renderer.add(
				new Text('First', { height: 50 }),
				new PageBreak(),
				new Text('Second'),
			);
			const { pdf, diagnostics, metrics } = await renderer.toArrayBuffer();
			assert(pdf, JSON.stringify(diagnostics.errors));
			expect(metrics.passes.map(({ reasons }) => reasons)).toEqual([
				[{ type: 'decoration-sample', decoration: 'footer' }],
				[
					{
						type: 'footer-height',
						pageNumber: 1,
						previousHeight: 0,
						requiredHeight: 20,
					},
				],
				[],
			]);
			const { pages } = await extractPdfSnapshot(pdf);
			expect(pages.map((page) => page.items.at(-1)?.text)).toEqual([
				'Pages 2',
				'Pages 2',
			]);
		});
	}
	it(`${backend} places the document ending on a new page only when needed`, async () => {
		for (const height of [120, 260]) {
			const renderer = new engine.Renderer();
			renderer.add(
				new Text('BODY', {
					width: 100,
					height: `${height}mm`,
				}),
			);
			renderer.setEndOfDocument(
				new Text('END', {
					width: 100,
					height: '30mm',
				}),
			);
			const { pdf, diagnostics } = await renderer.toArrayBuffer();
			assert(pdf, JSON.stringify(diagnostics.errors));
			const { pages } = await extractPdfSnapshot(pdf);
			expect(
				pages.map(({ items }) => items.map(({ text }) => text).filter(Boolean)),
			).toEqual(height === 120 ? [['BODY', 'END']] : [['BODY'], ['END']]);
			const ending = pages.at(-1)?.items.find(({ text }) => text === 'END');
			expect(ending?.y).toBeGreaterThan(95);
			expect(ending?.y).toBeLessThan(120);
		}
	});

	it(`${backend} moves an exact-fit Column intact and rejects one taller than the fresh body`, async () => {
		for (const extra of [0, 0.2]) {
			const renderer = new engine.Renderer();
			renderer.setHeader(new Text('Header', { width: 75 }), {
				height: 30,
				marginBottom: 11,
			});
			const bodyHeight = renderer.contentHeight;
			renderer.add(new Text('Previous', { width: 105 }));
			const card = new Column({
				width: 140,
				breakInside: 'avoid',
				minHeight: bodyHeight + (extra * 72) / 25.4,
			});
			card.add(new Text('Card', { width: 100 }));
			renderer.add(card);
			const { pdf, diagnostics } = await renderer.toArrayBuffer();
			if (extra) {
				expect(pdf).toBeNull();
				expect(diagnostics.errors).toMatchObject([
					{ code: 'vertical-overflow' },
				]);
			} else {
				assert(pdf, JSON.stringify(diagnostics.errors));
				const { pages } = await extractPdfSnapshot(pdf);
				expect(
					pages.map(({ items }) =>
						items.map(({ text }) => text).filter(Boolean),
					),
				).toEqual([
					['Header', 'Previous'],
					['Header', 'Card'],
				]);
			}
		}
	});

	it(`${backend} reports child width and content hidden by a fixed box height`, async () => {
		const renderer = new engine.Renderer();
		const card = new Column({
			width: 130,
			paddingLeft: 10,
			paddingRight: 10,
			height: '30mm',
		});
		card.add(
			new Text('The line is still inside the physical page.', {
				width: 112,
				height: '18mm',
			}),
			new Text('The combined height does not fit.', {
				width: 105,
				height: '18mm',
			}),
		);
		renderer.add(card);
		const { pdf, diagnostics } = await renderer.toArrayBuffer();
		expect(pdf).toBeNull();
		expect(diagnostics.errors).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					code: 'horizontal-overflow',
					path: expect.stringMatching(/\.children\[0\]$/),
				}),
				expect.objectContaining({
					code: 'vertical-overflow',
					message: expect.stringContaining('fixed height is 85.04 pt'),
				}),
			]),
		);
	});

	it(`${backend} fragments an auto Row with a long auto Column and an intact neighboring cell`, async () => {
		const renderer = new engine.Renderer({ marginTop: 0, marginBottom: 0 });
		const chapter = new Column({
			width: 100,
		}).add(
			new Text('First', {
				width: 90,
				height: '160mm',
			}),
			new Text('Second', {
				width: 90,
				height: '150mm',
			}),
		);
		const row = new Row({
			width: 200,
			alignItems: 'start',
		}).add(
			chapter,
			new Text('Side', {
				width: 70,
				height: '100mm',
			}),
		);
		renderer.add(row);
		const { pdf, diagnostics } = await renderer.toArrayBuffer();
		assert(pdf, JSON.stringify(diagnostics.errors));
		const { pages } = await extractPdfSnapshot(pdf);
		expect(
			pages.map(({ items }) =>
				items.map(({ text }) => text.trim()).filter(Boolean),
			),
		).toEqual([['First', 'Side'], ['Second']]);
	});

	it(`${backend} keeps horizontal wrap independent of page breaks`, async () => {
		const renderer = new engine.Renderer({ marginTop: 0, marginBottom: 0 });
		const row = new Row({
			width: 110,
			flexWrap: 'wrap',
			breakInside: 'auto',
		});
		for (const label of ['First', 'Second', 'Third']) {
			row.add(
				new Text(label, {
					width: 60,
					height: '100mm',
				}),
			);
		}
		renderer.add(row);
		renderer.add(new PageBreak());
		renderer.add(new Text('After', { width: 85 }));
		const { pdf, diagnostics } = await renderer.toArrayBuffer();
		assert(pdf, JSON.stringify(diagnostics.errors));
		const { pages } = await extractPdfSnapshot(pdf);
		expect(
			pages.map(({ items }) =>
				items.map(({ text }) => text.trim()).filter(Boolean),
			),
		).toEqual([['First', 'Second'], ['Third'], ['After']]);
	});

	it(`${backend} validates the resolved width of an auto-sized header image`, async () => {
		const renderer = new engine.Renderer();
		const source = fileURLToPath(
			new URL('../images/logo.png', import.meta.url),
		);
		renderer.setHeader(
			new Image(source, {
				width: 'auto',
				height: 100,
				maxWidth: renderer.contentWidth + 1,
			}),
		);
		const { pdf, diagnostics } = await renderer.toArrayBuffer();
		expect(pdf).toBeNull();
		expect(diagnostics.errors).toMatchObject([
			{ code: 'horizontal-overflow', path: 'header' },
		]);
	});

	it(`${backend} rejects an indivisible Delta image taller than a fresh body`, async () => {
		const renderer = new engine.Renderer();
		const image = new URL('../images/logo.png', import.meta.url);
		const delta = new Delta(
			[
				{
					insert: {
						image: backend === 'jsPDF' ? fileURLToPath(image) : image.href,
					},
					attributes: { width: 100, height: 1000 },
				},
			],
			{ width: 180 },
		);
		renderer.add(delta);
		const { pdf, diagnostics } = await renderer.toArrayBuffer();
		expect(pdf).toBeNull();
		expect(diagnostics.errors).toMatchObject([{ code: 'vertical-overflow' }]);
	});
}
