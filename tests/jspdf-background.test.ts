import { getDocument, OPS } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { expect, it, vi } from 'vitest';
import { Cell, Node, PageBreak, Table } from '../index.ts';
import { Renderer } from '../jspdf.ts';
import { renderPdf } from './render-pdf.ts';

it('keeps pattern references linear for variable-height table rows', async () => {
	const table = new Table(
		Array.from({ length: 80 }, () => new Cell('A')),
		{
			gridTemplateColumns: ['1fr', '1fr', '1fr', '1fr'],
			gridTemplateRows: Array.from(
				{ length: 20 },
				(_, i) => 30 + (i % 17) * 0.33,
			),
			cell: { backgroundImage: 'images/logo.png', backgroundSize: [40, 20] },
		},
	);
	const data = await renderPdf(new Renderer().add(table));
	const pdf = Buffer.from(data).toString('latin1');
	const patterns = pdf.match(/\/PatternType 1\b/g) ?? [];
	expect(patterns.length).toBeGreaterThan(20);
	// Only the page resources should reference the patterns, not every later tile.
	expect(pdf.match(/\/P\d+ \d+ 0 R/g)).toHaveLength(patterns.length);
});

it('shares dense A4 tiling patterns across pages and nodes by tile phase', async () => {
	const background = {
		backgroundImage: 'images/logo.png',
		backgroundSize: [7, 7],
	} as const;
	const renderer = new Renderer({ ...background, margin: 0 });
	const draw = vi.spyOn(renderer.doc, 'addImage');
	renderer.add(
		new Node({ ...background, height: 70 }),
		new PageBreak(),
		new Node({ ...background, height: 70, backgroundPosition: [7, -7] }),
		new Node({ ...background, height: 70, backgroundPosition: [3, 0] }),
	);
	const data = await renderPdf(renderer);
	expect(draw).toHaveBeenCalledTimes(2);
	expect(
		Buffer.from(data)
			.toString('latin1')
			.match(/\/PatternType 1\b/g),
	).toHaveLength(2);
	const task = getDocument({ data: new Uint8Array(data), stopAtErrors: true });
	try {
		const pdf = await task.promise;
		for (const pageNumber of [1, 2]) {
			const page = await pdf.getPage(pageNumber);
			const { fnArray } = await page.getOperatorList();
			expect(fnArray.filter((op) => op === OPS.setFillColorN)).toHaveLength(
				pageNumber === 1 ? 2 : 3,
			);
		}
	} finally {
		await task.destroy();
	}
});
