import { expect, it } from 'vitest';
import { Column, H1, Link, PageBreak, Text } from '../index.ts';
import { Renderer } from '../typst.ts';
import { extractPdfSnapshot } from './regression/extract-pdf-snapshot.ts';
import { renderPdf } from './render-pdf.ts';

it('refreshes direct page and link callbacks while reusing pagination', async () => {
	let label = 'Read';
	const renderer = new Renderer({ direct: true, size: [240, 300], margin: 10 });
	renderer.setFooter(
		({ pageNumber, totalPages }) =>
			new Text(`${label} ${pageNumber}/${totalPages}`),
	);
	renderer.add(
		new Link(({ pageNumber }) => `${label} page ${pageNumber}`, {
			href: '#last',
			width: 120,
		}),
		new PageBreak(),
		new H1('Last', { id: 'last' }),
	);
	for (label of ['Read', 'See']) {
		const { pages } = await extractPdfSnapshot(await renderPdf(renderer));
		expect(pages).toHaveLength(2);
		expect(pages[0].items.map((item) => item.text).filter(Boolean)).toEqual([
			`${label} page 2`,
			`${label} 1/2`,
		]);
		expect(pages[1].items.map((item) => item.text)).toContain(`${label} 2/2`);
	}
});

it('measures and paginates direct text inside padded columns like source', async () => {
	const body = new Column(
		[new Text('Station name and destination. '.repeat(18))],
		{ width: 155, padding: 7 },
	);
	const options = { size: [220, 260] as [number, number], margin: 15 };
	const source = new Renderer(options);
	const direct = new Renderer({ ...options, direct: true });
	const expected = await source.measure(body);
	const measured = await direct.measure(body);
	expect(measured.width).toBeCloseTo(expected.width, 2);
	expect(measured.height).toBeCloseTo(expected.height, 2);
	expect(await extractPdfSnapshot(await renderPdf(direct.add(body)))).toEqual(
		await extractPdfSnapshot(await renderPdf(source.add(body))),
	);
});
