import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import * as jspdf from '../index.ts';
import * as typst from '../typst.ts';
import { extractPdfSnapshot } from './regression/extract-pdf-snapshot.ts';

for (const [backend, engine] of [
	['jsPDF', jspdf],
	['Typst', typst],
] as const) {
	it(`${backend} checks actual glyph widths when maxWidth exceeds the page`, async () => {
		for (const glyph of ['i', 'W']) {
			const renderer = new engine.Renderer();
			renderer.addNode(
				new engine.Text(glyph.repeat(100), {
					maxWidth: 900,
				}) as never,
			);
			const { pdf, diagnostics } = await renderer.toArrayBuffer();
			expect(diagnostics.errors.map(({ code }) => code)).toEqual(
				glyph === 'i' ? [] : ['horizontal-overflow'],
			);
			expect(Boolean(pdf)).toBe(glyph === 'i');
		}
	});

	it(`${backend} keeps wrapped left-aligned text at the column edge in RTL documents`, async () => {
		const renderer = new engine.Renderer({ language: 'ar' });
		const column = new engine.Column({ width: 100 });
		column.addNode(
			new engine.Text('Anchor', { width: 100, textAlign: 'left' }) as never,
		);
		column.addNode(
			new engine.Text('Wrapped words in a narrow column', {
				textAlign: 'left',
			}) as never,
		);
		renderer.addNode(column as never);
		const { pdf, diagnostics } = await renderer.toArrayBuffer();
		assert(pdf, JSON.stringify(diagnostics.errors));
		const { pages } = await extractPdfSnapshot(pdf);
		const items = pages[0].items.filter(({ text }) => text.trim());
		expect(items.length).toBeGreaterThan(2);
		expect(items[1].x).toBeCloseTo(items[0].x, 1);
	});

	it(`${backend} returns a byte view of the same in-flight PDF`, async () => {
		const renderer = new engine.Renderer();
		renderer.addNode(new engine.Text('Hello') as never);
		const [bytes, buffer] = await Promise.all([
			renderer.toUint8Array(),
			renderer.toArrayBuffer(),
		]);
		assert(bytes.pdf instanceof Uint8Array);
		expect(bytes.pdf.buffer).toBe(buffer.pdf);
		expect(bytes.diagnostics).toBe(buffer.diagnostics);
		expect(new TextDecoder().decode(bytes.pdf.subarray(0, 5))).toBe('%PDF-');
		expect(new Blob([bytes.pdf]).size).toBe(buffer.pdf?.byteLength);
	});

	it(`${backend} fragments Text by default without losing lines, and rejects avoid for the same text`, async () => {
		const lines = Array.from({ length: 85 }, (_, i) => `Line ${i + 1}`);
		for (const breakInside of [undefined, 'avoid'] as const) {
			const renderer = new engine.Renderer();
			renderer.addNode(
				new engine.Text(lines.join('\n'), { breakInside }) as never,
			);
			const { pdf, diagnostics } = await renderer.toArrayBuffer();
			if (breakInside === 'avoid') {
				expect(pdf).toBeNull();
				expect(diagnostics.errors).toMatchObject([
					{ code: 'vertical-overflow' },
				]);
			} else {
				assert(pdf, JSON.stringify(diagnostics.errors));
				const { pages } = await extractPdfSnapshot(pdf);
				expect(pages.length).toBeGreaterThan(1);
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
		renderer.addNode(new engine.Text('BEFORE') as never);
		for (const size of [undefined, 'landscape letter'] as const) {
			const page = new engine.Page({ size, breakInside: 'auto' });
			const outer = new engine.Column({ width: 1000, breakInside: 'avoid' });
			const inner = new engine.Column({ width: 1000 });
			inner.addNode(
				new engine.Text(size ?? 'a4', {
					width: 1000,
					textAlign: 'right',
				}) as never,
			);
			outer.addNode(inner as never);
			page.addNode(outer as never);
			renderer.addNode(page as never);
		}
		renderer.addNode(new engine.Text('AFTER') as never);
		const { pdf, diagnostics } = await renderer.toArrayBuffer();
		assert(pdf, JSON.stringify(diagnostics.errors));
		const { pages } = await extractPdfSnapshot(pdf);
		expect(
			pages.map(({ width, height, items }) => [width > height, items[0]?.text]),
		).toEqual([
			[true, 'BEFORE'],
			[false, 'a4'],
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
			expect(
				() => new engine.Renderer({ size: size as jspdf.PageSize }),
			).toThrow(RangeError);
		}
		const renderer = new engine.Renderer();
		expect(() =>
			renderer.addPage(() => new engine.Node() as never, {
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
			const page = new engine.Page({
				size: 'a4 landscape',
				breakInside: 'auto',
			});
			if (reason === 'vertical-overflow') {
				page.addNodes(
					['FIRST', 'SECOND'].map(
						(text) => new engine.Text(text, { height: '100mm' }),
					) as never,
				);
			} else if (reason === 'invalid-page-break') {
				page.addNode(new engine.PageBreak() as never);
			} else {
				page.addNode(
					new engine.Column().addNode(new engine.Page() as never) as never,
				);
			}
			renderer.addNode(page as never);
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
			renderer.addNode(
				new engine.Text('ALPHA BRAVO CHARLIE DELTA', {
					width,
					maxWidth: 80,
					paddingLeft: 5,
					paddingRight: 23,
				}) as never,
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
		renderer.addNode(
			new engine.Text('LEFT', { ...box, paddingTop: 9 }) as never,
		);
		renderer.addNode(
			new engine.Text('RIGHT', {
				...box,
				paddingBottom: 27,
				textAlign: 'right',
				alignContent: 'end',
			}) as never,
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
		const row = new engine.Row({
			width: 120,
			paddingLeft: 7,
			paddingRight: 7,
			columnGap: 12,
		});
		row.addNodes([
			new engine.Node({ width: 38 }),
			new engine.Node({ width: 57 }),
		] as never);
		renderer.addNode(row as never);
		renderer.addNode(
			new engine.Row({
				width: renderer.contentWidth + 1,
				maxWidth: renderer.contentWidth + 1,
				flexWrap: 'wrap',
			}) as never,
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
		for (const [Outer, Middle] of [
			[engine.Row, engine.Column],
			[engine.Column, engine.Row],
		] as const) {
			for (const height of [20, 300]) {
				const renderer = new engine.Renderer();
				const inner = new Outer({ width: 100 }).addNode(
					new engine.Text('Nested', {
						width: 80,
						minHeight: `${height}mm`,
					}) as never,
				);
				const middle = new Middle({ width: 110 }).addNode(inner as never);
				renderer.addNode(
					new Outer({ width: 120, breakInside: 'avoid' }).addNode(
						middle as never,
					) as never,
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
		renderer.addNode(
			new engine.Text('I', {
				width: 300,
				fontSize: 1000,
			}) as never,
		);
		const { pdf, diagnostics } = await renderer.toArrayBuffer();
		expect(pdf).toBeNull();
		expect(diagnostics.errors).toMatchObject([
			{ code: 'vertical-overflow', path: expect.stringContaining('body') },
		]);
	});

	it(`${backend} rejects foreign nodes immediately and diagnoses shared instances during render`, async () => {
		const renderer = new engine.Renderer();
		const text = new engine.Text('Shared');
		const first = new engine.Column().addNode(text as never);
		const second = new engine.Column().addNode(text as never);
		renderer.addNode(first as never);
		renderer.addNode(second as never);
		const foreign = new engine.Text('Foreign');
		new engine.Renderer().addNode(foreign as never);
		expect(() => renderer.addNode(foreign as never)).toThrow(
			/different renderer/i,
		);
		const { pdf, diagnostics } = await renderer.toArrayBuffer();
		expect(pdf).toBeNull();
		expect(diagnostics.errors).toMatchObject([
			{
				code: 'invalid-nesting',
				path: 'body[1].children[0]',
				message: expect.stringContaining('body[0].children[0]'),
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
			renderer.addNode(
				new engine.Column({
					...settings,
					minHeight: 10,
				}) as never,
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
				new engine.Text('HEADER1\nHEADER2', {
					width: 150,
					fontSize: 24,
				}) as never,
				{ height: slot === 'header' ? 5 : undefined },
			);
			if (!slot) renderer.addNode(new engine.Text('BODY') as never);
			renderer.setFooter(
				new engine.Text('FOOTER1\nFOOTER2', {
					width: 150,
					fontSize: 24,
				}) as never,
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

	it(`${backend} validates the actual footer returned for a later page`, async () => {
		const renderer = new engine.Renderer();
		renderer.setFooter(
			({ pageNumber }: { pageNumber: number }) =>
				new engine.Text(pageNumber === 1 ? 'Short' : 'Longer\nSecond line', {
					width: 150,
				}) as never,
		);
		renderer.addNode(new engine.Text('ONE') as never);
		renderer.addNode(new engine.PageBreak() as never);
		renderer.addNode(new engine.Text('TWO') as never);
		const { pdf, diagnostics } = await renderer.toArrayBuffer();
		expect(pdf).toBeNull();
		expect(diagnostics.errors).toMatchObject([
			{ code: 'vertical-overflow', path: expect.stringMatching(/^footer/) },
		]);
	});

	it(`${backend} places the document ending on a new page only when needed`, async () => {
		for (const height of [120, 260]) {
			const renderer = new engine.Renderer();
			renderer.addNode(
				new engine.Text('BODY', {
					width: 100,
					height: `${height}mm`,
				}) as never,
			);
			renderer.setEndOfDocument(
				new engine.Text('END', {
					width: 100,
					height: '30mm',
				}) as never,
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
			renderer.setHeader(new engine.Text('Header', { width: 75 }) as never, {
				height: 30,
				marginBottom: 11,
			});
			const bodyHeight =
				renderer.doc.internal.pageSize.height - renderer.totalPageMargins;
			renderer.addNode(new engine.Text('Previous', { width: 105 }) as never);
			const card = new engine.Column({
				width: 140,
				breakInside: 'avoid',
				minHeight: bodyHeight + (extra * 72) / 25.4,
			});
			card.addNode(new engine.Text('Card', { width: 100 }) as never);
			renderer.addNode(card as never);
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
		const card = new engine.Column({
			width: 130,
			paddingLeft: 10,
			paddingRight: 10,
			height: '30mm',
		});
		card.addNodes([
			new engine.Text('The line is still inside the physical page.', {
				width: 112,
				height: '18mm',
			}),
			new engine.Text('The combined height does not fit.', {
				width: 105,
				height: '18mm',
			}),
		] as never);
		renderer.addNode(card as never);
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
		const chapter = new engine.Column({
			width: 100,
		}).addNodes([
			new engine.Text('First', {
				width: 90,
				height: '160mm',
			}),
			new engine.Text('Second', {
				width: 90,
				height: '150mm',
			}),
		] as never);
		const row = new engine.Row({
			width: 200,
			alignItems: 'flex-start',
		}).addNodes([
			chapter,
			new engine.Text('Side', {
				width: 70,
				height: '100mm',
			}),
		] as never);
		renderer.addNode(row as never);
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
		const row = new engine.Row({
			width: 110,
			flexWrap: 'wrap',
			breakInside: 'auto',
		});
		for (const label of ['First', 'Second', 'Third']) {
			row.addNode(
				new engine.Text(label, {
					width: 60,
					height: '100mm',
				}) as never,
			);
		}
		renderer.addNode(row as never);
		renderer.addNode(new engine.PageBreak() as never);
		renderer.addNode(new engine.Text('After', { width: 85 }) as never);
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
			new engine.Image(source, {
				width: 'auto',
				height: 100,
				maxWidth: renderer.contentWidth + 1,
			}) as never,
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
		const delta = new engine.Delta(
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
		renderer.addNode(delta as never);
		const { pdf, diagnostics } = await renderer.toArrayBuffer();
		expect(pdf).toBeNull();
		expect(diagnostics.errors).toMatchObject([{ code: 'vertical-overflow' }]);
	});
}
