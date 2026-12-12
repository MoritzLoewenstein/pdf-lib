import { describe, expect, it } from 'vitest';
import { Column, H2, Paragraph, Table, TableCell, Text } from '../index.ts';
import * as jspdf from '../jspdf.ts';
import * as typst from '../typst.ts';
import { extractPdfSnapshot } from './regression/extract-pdf-snapshot.ts';
import { renderPdf } from './render-pdf.ts';

async function snapshot(renderer: jspdf.Renderer | typst.Renderer) {
	return extractPdfSnapshot(await renderPdf(renderer));
}

it('keeps custom layout factories specific to their engine', async () => {
	const label = new Text('Label');
	const custom = new jspdf.CustomNode((layout) => layout(label));
	const { pdf, diagnostics } = await new typst.Renderer()
		.addNode(custom)
		.toArrayBuffer();
	expect(pdf).toBeNull();
	expect(diagnostics.errors[0].message).toContain('another engine');
	const { pages } = await snapshot(
		new jspdf.Renderer().addNode(custom).addNode(custom),
	);
	expect(pages[0].items.map((item) => item.text)).toEqual(['Label', 'Label']);
});

it('renders one definition concurrently with independent document defaults', async () => {
	const heading = new H2('Title');
	const component = new Column({ width: 220 }).addNodes([
		heading,
		new Text('Body'),
		new Table([new TableCell('Cell')], {
			gridTemplateColumns: [120],
			cellBorderWidth: 0,
		}),
	]);
	const renderers = [
		jspdf.Renderer,
		typst.Renderer,
		jspdf.Renderer,
		typst.Renderer,
	].map((Renderer, i) =>
		new Renderer({
			margin: 20,
			fontSize: 10 + i,
			headings: { 2: { fontSize: 18 + i } },
			tableCell: { padding: 2 + i },
		}).addNode(component),
	);
	const results = await Promise.all(renderers.map(snapshot));
	for (const [i, { pages }] of results.entries()) {
		const items = pages[0].items.filter((item) => item.text.trim());
		expect(items).toMatchObject([
			{ text: 'Title', height: 18 + i },
			{ text: 'Body', height: 10 + i },
			{ text: 'Cell', x: 22 + i },
		]);
	}
	expect(heading.settings).toEqual({ headingLevel: 2 });
});

describe.each([
	['jsPDF', jspdf],
	['Typst', typst],
] as const)('%s placements', (_name, engine) => {
	it('measures wrapping and margins without adding the node to the document', async () => {
		const renderer = new engine.Renderer();
		const paragraph = new Paragraph('One two three four five six seven eight');
		const narrow = await renderer.measure(paragraph, { width: 70 });
		const wide = await renderer.measure(paragraph, { width: 300 });
		expect(narrow.width).toBeCloseTo(70);
		expect(narrow.height).toBeGreaterThan(wide.height);
		expect(wide.height).toBeGreaterThan(0);
		const box = new Column({
			width: 80,
			height: '1in',
			marginTop: 4,
			marginBottom: 7,
		});
		expect(await renderer.measure(box)).toMatchObject({
			width: 80,
			height: 72,
			totalHeight: 83,
		});
		const { pages } = await snapshot(renderer.addNode(new Text('Only')));
		expect(pages[0].items.map((item) => item.text)).toEqual(['Only']);
	});

	it('wraps one paragraph independently at two widths and rebuilds on the next render', async () => {
		const paragraph = new Paragraph('One two three four five six seven eight');
		const narrow = new Column({ width: 70 }).addNode(paragraph);
		const wide = new Column({ width: 300 }).addNode(paragraph);
		const renderer = new engine.Renderer().addNode(narrow).addNode(wide);
		const { pages } = await snapshot(renderer);
		const lines = pages[0].items.filter((item) => item.text.trim());
		expect(lines.length).toBeGreaterThan(2);
		expect(lines.at(-1)?.text).toBe('One two three four five six seven eight');
		for (const line of lines.slice(0, -1))
			expect(line.width).toBeLessThanOrEqual(70);
		narrow.addNode(new Text('Added'));
		const second = await snapshot(renderer);
		expect(
			second.pages[0].items.filter((item) => item.text === 'Added'),
		).toHaveLength(1);
	});
	it('accepts the same definition in decorations, body and page factories', async () => {
		const label = new Text('Repeated');
		const renderer = new engine.Renderer()
			.setHeader(label)
			.setFooter(() => label, { height: 30 })
			.addNode(label)
			.addPage(async () => label);
		const { pages } = await snapshot(renderer);
		expect(pages).toHaveLength(2);
		for (const page of pages)
			expect(
				page.items.filter((item) => item.text === 'Repeated'),
			).toHaveLength(3);
	});
});
