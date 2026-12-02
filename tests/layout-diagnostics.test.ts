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
	it(`${backend} reports row widths including insets, padding and gaps, and never saves an invalid layout`, async () => {
		const renderer = new engine.Renderer({ insetLeft: 51, insetRight: 29 });
		const r = renderer as never;
		const row = new engine.Row(r, { width: 120, paddingX: 7, columnGap: 12 });
		row.addNodes([
			new engine.Node(r, { width: 38 }),
			new engine.Node(r, { width: 57 }),
		] as never);
		renderer.addNode(row as never);
		renderer.addNode(
			new engine.Row(r, {
				width: renderer.contentWidth + 1,
				wrap: true,
			}) as never,
		);
		const { pdf, diagnostics } = await renderer.toArrayBuffer();
		expect(pdf).toBeNull();
		expect(diagnostics.errors).toMatchObject([
			{
				code: 'horizontal-overflow',
				message: expect.stringContaining('107.00 units; inner width is 106.00'),
			},
			{ code: 'horizontal-overflow' },
		]);
		// This would fail with ENOENT if save attempted to write an invalid PDF.
		expect(await renderer.save('/dev/null/invalid')).toEqual({ diagnostics });
	});

	it(`${backend} detects incompatible fragmentation through intervening containers`, async () => {
		const renderer = new engine.Renderer();
		const r = renderer as never;
		for (const [Outer, Middle] of [
			[engine.Row, engine.Column],
			[engine.Column, engine.Row],
		] as const) {
			const inner = new Outer(r, { width: 100, breakInside: 'auto' });
			const middle = new Middle(r, { width: 110 }).addNode(inner as never);
			renderer.addNode(
				new Outer(r, { width: 120, breakInside: 'avoid' }).addNode(
					middle as never,
				) as never,
			);
		}
		const { pdf, diagnostics } = await renderer.toArrayBuffer();
		expect(pdf).toBeNull();
		expect(diagnostics.errors).toMatchObject([
			{
				code: 'invalid-nesting',
				path: expect.stringMatching(/\.children\[0\]\.children\[0\]$/),
				message: expect.stringContaining('indivisible Row'),
			},
			{
				code: 'invalid-nesting',
				path: expect.stringMatching(/\.children\[0\]\.children\[0\]$/),
				message: expect.stringContaining('indivisible Column'),
			},
		]);
	});

	it(`${backend} moves an exact-fit Column intact and rejects one taller than the fresh body`, async () => {
		for (const extra of [0, 0.2]) {
			const renderer = new engine.Renderer();
			const r = renderer as never;
			renderer.setHeader(new engine.Text(r, 'Header', { width: 75 }) as never, {
				height: 30,
				marginBottom: 11,
			});
			const bodyHeight =
				renderer.doc.internal.pageSize.height - renderer.totalPageMargins;
			renderer.addNode(new engine.Text(r, 'Previous', { width: 105 }) as never);
			const card = new engine.Column(r, {
				width: 140,
				breakInside: 'avoid',
				minHeight: bodyHeight + extra,
			});
			card.addNode(new engine.Text(r, 'Card', { width: 100 }) as never);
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
		const r = renderer as never;
		const card = new engine.Column(r, {
			width: 130,
			paddingX: 10,
			fixedHeight: 30,
		});
		card.addNodes([
			new engine.Text(r, 'The line is still inside the physical page.', {
				width: 112,
				fixedHeight: 18,
			}),
			new engine.Text(r, 'The combined height does not fit.', {
				width: 105,
				fixedHeight: 18,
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
					message: expect.stringContaining('fixed height is 30.00 mm'),
				}),
			]),
		);
	});

	it(`${backend} fragments an auto Row with a long auto Column and an intact neighboring cell`, async () => {
		const renderer = new engine.Renderer({ insetTop: 0, insetBottom: 0 });
		const r = renderer as never;
		const chapter = new engine.Column(r, {
			width: 100,
		}).addNodes([
			new engine.Text(r, 'First', { width: 90, fixedHeight: 160 }),
			new engine.Text(r, 'Second', { width: 90, fixedHeight: 150 }),
		] as never);
		const row = new engine.Row(r, {
			width: 200,
			fillHeight: false,
		}).addNodes([
			chapter,
			new engine.Text(r, 'Side', { width: 70, fixedHeight: 100 }),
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
		const renderer = new engine.Renderer({ insetTop: 0, insetBottom: 0 });
		const r = renderer as never;
		const row = new engine.Row(r, {
			width: 110,
			wrap: true,
			breakInside: 'auto',
			breakPageAfter: true,
		});
		for (const label of ['First', 'Second', 'Third']) {
			row.addNode(
				new engine.Text(r, label, { width: 60, fixedHeight: 100 }) as never,
			);
		}
		renderer.addNode(row as never);
		renderer.addNode(new engine.Text(r, 'After', { width: 85 }) as never);
		const { pdf, diagnostics } = await renderer.toArrayBuffer();
		assert(pdf, JSON.stringify(diagnostics.errors));
		const { pages } = await extractPdfSnapshot(pdf);
		expect(
			pages.map(({ items }) =>
				items.map(({ text }) => text.trim()).filter(Boolean),
			),
		).toEqual([['First', 'Second'], ['Third'], ['After']]);
	});

	it(`${backend} rejects an indivisible Delta image taller than a fresh body`, async () => {
		const renderer = new engine.Renderer();
		const image = new URL('../images/logo.png', import.meta.url);
		const delta = new engine.Delta(
			renderer as never,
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
