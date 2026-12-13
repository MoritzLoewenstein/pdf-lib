import assert from 'node:assert/strict';
import { expect, it } from 'vitest';
import { PageBreak, Text } from '../index.ts';
import * as jspdf from '../jspdf.ts';
import * as typst from '../typst.ts';
import { extractPdfSnapshot } from './regression/extract-pdf-snapshot.ts';

it('Typst reuses unchanged pagination but refreshes factories and changed bodies', async () => {
	const renderer = new typst.Renderer();
	let label = 'First';
	renderer.setHeader(({ totalPages }) => new Text(`${label} ${totalPages}`));
	renderer.add(new Text('One'));
	const first = await renderer.toArrayBuffer();
	expect(first.metrics.typstCompilerCalls).toBe(2);
	label = 'Next';
	const repeat = await renderer.toArrayBuffer();
	expect(repeat.metrics.typstCompilerCalls).toBe(1);
	assert(repeat.pdf);
	expect((await extractPdfSnapshot(repeat.pdf)).pages[0].items).toContainEqual(
		expect.objectContaining({ text: 'Next 1' }),
	);
	renderer.add(new PageBreak(), new Text('Two'), new Text('More'));
	const changed = await renderer.toArrayBuffer();
	expect(changed.totalPages).toBe(2);
	assert(changed.pdf);
	expect((await extractPdfSnapshot(changed.pdf)).pages[1].items).toContainEqual(
		expect.objectContaining({ text: 'Next 2' }),
	);
});

for (const [backend, engine] of [
	['jsPDF', jspdf],
	['Typst', typst],
] as const) {
	it(`${backend} numbers dynamic headers and footers across flow and explicit pages`, async () => {
		const renderer = new engine.Renderer({ margin: 20 });
		renderer.setHeader(
			({ pageNumber, totalPages }) =>
				new Text(`H${pageNumber}/${totalPages}`, {
					height: renderer.contentWidth === 760 ? 40 : 20,
				}),
			{ marginBottom: 5 },
		);
		expect(renderer.totalPageMargins).toBeCloseTo(65);
		renderer.setFooter(
			({ pageNumber, totalPages }) => new Text(`F${pageNumber}/${totalPages}`),
			{ height: 25, marginTop: 5 },
		);
		renderer.add(new Text('One')).add(new PageBreak()).add(new Text('Two'));
		renderer.addPage(
			() => {
				expect(renderer.totalPageMargins).toBeCloseTo(115);
				return new Text('Three');
			},
			{ size: [800, 500] },
		);
		renderer.add(new Text('Four'));
		const { pdf, diagnostics } = await renderer.toArrayBuffer();
		assert(pdf, JSON.stringify(diagnostics.errors));
		const { pages } = await extractPdfSnapshot(pdf);
		expect(pages).toHaveLength(4);
		for (const [i, { items }] of pages.entries()) {
			expect(items.map(({ text }) => text.trim())).toEqual(
				expect.arrayContaining([`H${i + 1}/4`, `F${i + 1}/4`]),
			);
		}
	});

	it(`${backend} repaginates and updates both factories when a later header grows`, async () => {
		const renderer = new engine.Renderer({ size: [200, 300], margin: 20 });
		renderer.setHeader(
			({ pageNumber, totalPages }) =>
				new Text(`H${pageNumber}/${totalPages}`, {
					height: pageNumber === 2 ? 50 : 20,
				}),
		);
		renderer.setFooter(
			({ pageNumber, totalPages }) =>
				new Text(`F${pageNumber}/${totalPages}`, { height: 20 }),
		);
		for (const label of ['A', 'B', 'C'])
			renderer.add(new Text(label, { height: 90 }));
		const { pdf, diagnostics, metrics } = await renderer.toArrayBuffer();
		assert(pdf, JSON.stringify(diagnostics.errors));
		expect(metrics.passes.map(({ reasons }) => reasons)).toEqual([
			[
				{
					type: 'header-height',
					pageNumber: 2,
					previousHeight: 20,
					requiredHeight: 50,
				},
			],
			[],
		]);
		const { pages } = await extractPdfSnapshot(pdf);
		expect(pages).toHaveLength(3);
		for (const [i, { items }] of pages.entries())
			expect(items.map((item) => item.text)).toEqual(
				expect.arrayContaining([`H${i + 1}/3`, 'ABC'[i], `F${i + 1}/3`]),
			);
	});

	it(`${backend} replaces provisional decoration heights with actual maxima`, async () => {
		const renderer = new engine.Renderer({ size: [200, 300], margin: 20 });
		renderer.setHeader(
			({ totalPages }) =>
				new Text('Header', { height: totalPages === 1 ? 120 : 20 }),
		);
		renderer.setFooter(
			({ totalPages }) =>
				new Text('Footer', { height: totalPages === 1 ? 20 : 100 }),
		);
		renderer.add(
			new Text('A', { height: 80 }),
			new PageBreak(),
			new Text('B', { height: 80 }),
		);
		const result = await renderer.toArrayBuffer();
		expect(result.diagnostics.errors).toEqual([]);
		expect(result.totalPages).toBe(2);
		expect(result.metrics.passes[0].reasons).toContainEqual({
			type: 'header-height',
			pageNumber: 1,
			previousHeight: 120,
			requiredHeight: 20,
		});
	});

	it(`${backend} checks explicit header slots on fixed pages`, async () => {
		const renderer = new engine.Renderer();
		renderer.setHeader(
			({ pageNumber }) => new Text('Header', { height: pageNumber * 20 }),
			{ height: 25 },
		);
		renderer.addPage(new Text('One')).addPage(new Text('Two'));
		const { pdf, diagnostics } = await renderer.toArrayBuffer();
		expect(pdf).toBeNull();
		expect(diagnostics.errors).toMatchObject([
			{ code: 'vertical-overflow', path: 'header[2]' },
		]);
	});
}
