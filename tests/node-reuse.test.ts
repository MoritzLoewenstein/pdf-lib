import { describe, expect, it } from 'vitest';
import {
	Cell,
	Column,
	Delta,
	Grid,
	H2,
	OrderedList,
	Page,
	Paragraph,
	Row,
	Table,
	Text,
} from '../index.ts';
import * as jspdf from '../jspdf.ts';
import * as typst from '../typst.ts';
import { extractPdfSnapshot } from './regression/extract-pdf-snapshot.ts';
import { renderPdf } from './render-pdf.ts';

async function snapshot(renderer: jspdf.Renderer | typst.Renderer) {
	return extractPdfSnapshot(await renderPdf(renderer));
}

it('snapshots authored content while retaining nested list nodes', async () => {
	const color: [number, number, number] = [20, 30, 40];
	const runs = [{ text: 'Original', color }];
	const ops = [{ insert: 'Message', attributes: { bold: true, color } }];
	const sublist = new OrderedList(['Child']);
	const items = [runs, sublist];
	const list = new OrderedList(items);
	const paragraph = new Paragraph(runs);
	const delta = new Delta({ ops });
	runs[0].text = 'Changed';
	items.pop();
	ops[0].attributes.bold = false;
	ops[0].insert = 'Changed';
	color[0] = 255;
	expect(list.items[1]).toBe(sublist);
	expect(paragraph.content).toEqual([
		{ text: 'Original', color: [20, 30, 40] },
	]);
	expect(list.items[0]).toEqual(paragraph.content);
	expect(delta.operations).toEqual([
		{ insert: 'Message', attributes: { bold: true, color: [20, 30, 40] } },
	]);
	for (const Renderer of [jspdf.Renderer, typst.Renderer]) {
		const { pages } = await snapshot(
			new Renderer().add(paragraph, delta, list),
		);
		const text = pages[0].items.map((i) => i.text).join('');
		expect(text).toMatch(/Original.*Message.*Original.*Child/);
	}
});

it('keeps custom layout factories specific to their engine', async () => {
	const label = new Text('Label');
	const custom = new jspdf.CustomNode((layout) => layout(label));
	const { pdf, diagnostics } = await new typst.Renderer()
		// @ts-expect-error Typst also rejects custom nodes at runtime.
		.add(custom)
		.toArrayBuffer();
	expect(pdf).toBeNull();
	expect(diagnostics.errors[0].message).toMatch(/custom node/i);
	const { pages } = await snapshot(
		new jspdf.Renderer().add(custom).add(custom),
	);
	expect(pages[0].items.map((item) => item.text)).toEqual(['Label', 'Label']);
});

it('renders one definition concurrently with independent document defaults', async () => {
	const heading = new H2('Title');
	const component = new Column({ width: 220 }).add(
		heading,
		new Text('Body'),
		new Table([new Cell('Cell')], {
			gridTemplateColumns: [120],
			cell: { borderWidth: 0 },
		}),
	);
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
		}).add(component),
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
	it('fits a Delta to the parent regardless of alignment or page width', async () => {
		const renderer = new engine.Renderer({ size: [800, 500] });
		for (const textAlign of ['left', 'justify'] as const) {
			const delta = new Delta(
				[{ insert: 'One two three four five six seven eight\n' }],
				{ textAlign },
			);
			const narrow = await renderer.measure(delta, { width: 120 });
			const wide = await renderer.measure(delta, { width: 700 });
			expect(narrow.width).toBeCloseTo(120);
			expect(wide.width).toBeCloseTo(700);
			expect(narrow.height).toBeGreaterThan(wide.height);
			renderer.add(new Column([delta], { width: 140, padding: 10 }));
		}
		const { pages } = await snapshot(renderer);
		expect(
			pages[0].items.filter((item) => item.text.includes('One')),
		).toHaveLength(2);
	});

	it('measures each page at its own content width without changing the renderer', async () => {
		const renderer = new engine.Renderer({
			size: [480, 640],
			marginLeft: 15,
			marginRight: 25,
		});
		const text = new Delta([{ insert: `${'Hello world '.repeat(10)}\n` }]);
		const wide = renderer.measure(new Page([text], { size: [800, 500] }));
		expect(renderer.contentWidth).toBe(440);
		const [large, small, normal] = await Promise.all([
			wide,
			renderer.measure(new Page([text], { size: [200, 500] })),
			renderer.measure(new Page([text])),
		]);
		expect(large.width).toBeCloseTo(760);
		expect(small.width).toBeCloseTo(160);
		expect(normal.width).toBeCloseTo(440);
		expect(large.height).toBeLessThan(normal.height);
		expect(small.height).toBeGreaterThan(normal.height);
		const shared = { padding: 5, marginTop: 25, marginBottom: 17 };
		const padded = await renderer.measure(new Page([text], shared));
		expect(padded.totalHeight).toBe(padded.height);
		const capped = new Page([text], {
			size: [800, 500],
			width: 700,
			maxWidth: 600,
		});
		expect((await renderer.measure(capped)).width).toBeCloseTo(600);
		expect(renderer.contentWidth).toBe(440);
	});

	it('resolves percentages and nested wrapping at the measured content width', async () => {
		const renderer = new engine.Renderer({ size: [400, 500], margin: 20 });
		const wide = new engine.Renderer({ size: [900, 650], margin: 20 });
		const child = new Column([new Paragraph('Hello world '.repeat(50))]);
		const page = new Page([child], { size: [900, 650], maxWidth: '50%' });
		const column = new Column([child], { width: '50%' });
		const grid = new Grid([new Cell(child)], {
			gridTemplateColumns: ['1fr'],
			width: '50%',
		});
		const pending = [page, column, grid].map((node) =>
			renderer.measure(node, node === page ? {} : { width: 860 }),
		);
		expect(renderer.contentWidth).toBe(360);
		const results = await Promise.all(pending);
		for (const [i, node] of [page, column, grid].entries()) {
			expect(results[i].width).toBeCloseTo(430);
			expect(results[i].height).toBeCloseTo((await wide.measure(node)).height);
		}
		expect((await renderer.measure(column)).width).toBeCloseTo(180);
	});

	it('resolves the same page size via both entry points and restores document geometry', async () => {
		const renderer = new engine.Renderer({ size: [480, 640], margin: 20 });
		const children = [new Text('Title')];
		const row = new Row(children, { gap: 5 });
		children.pop();
		expect(row.children).toHaveLength(1);
		const page = new Page([row], { size: [360, 280] });
		const extra = new Text('Extra');
		expect(page.add(extra).removeLastNode()).toBe(extra);
		renderer
			.add(page, new Page([row]))
			.addPage(page)
			.addPage(page, { size: [320, 420] });
		if (renderer instanceof jspdf.Renderer)
			renderer.addPage(
				() => {
					expect(renderer).toMatchObject({
						pageWidth: 330,
						pageHeight: 250,
						contentWidth: 290,
						contentHeight: 210,
					});
					return row;
				},
				{ size: [330, 250] },
			);
		else renderer.addPage(row, { size: [330, 250] });
		const { pages } = await snapshot(renderer);
		expect(pages.map(({ width, height }) => [width, height])).toEqual([
			[360, 280],
			[480, 640],
			[360, 280],
			[320, 420],
			[330, 250],
		]);
		expect(renderer).toMatchObject({
			pageWidth: 480,
			pageHeight: 640,
			contentWidth: 440,
			contentHeight: 600,
		});
	});

	if (engine === jspdf)
		it('rejects a factory that changes the active page size', async () => {
			const renderer = new jspdf.Renderer({ size: 'letter' });
			const result = await renderer
				.addPage(() => new Page({ size: 'a5' }))
				.toUint8Array();
			expect(result.pdf).toBeNull();
			expect(result.diagnostics.errors[0].message).toContain(
				'Set the page size on addPage()',
			);
		});

	it('rejects invalid measurements without contaminating subsequent renders', async () => {
		const renderer = new engine.Renderer();
		const invalid = new Column([
			new Text('Missing', { fontFamily: 'Unknown family' }),
		]);
		await expect(renderer.measure(invalid)).rejects.toThrow(
			'Unknown fontFamily "Unknown family"',
		);
		await expect(
			renderer.measure(new Text('Bad', { fontSize: -1 })),
		).rejects.toThrow('fontSize');
		await expect(
			renderer.measure(new Text('Bad'), { width: 0 }),
		).rejects.toThrow('width');
		const { diagnostics } = await renderer.add(new Text('OK')).toUint8Array();
		expect(diagnostics.errors).toEqual([]);
	});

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
		const { pages } = await snapshot(renderer.add(new Text('Only')));
		expect(pages[0].items.map((item) => item.text)).toEqual(['Only']);
	});

	it('wraps one paragraph independently at two widths and rebuilds on the next render', async () => {
		const paragraph = new Paragraph('One two three four five six seven eight');
		const narrow = new Column({ width: 70 }).add(paragraph);
		const wide = new Column({ width: 300 }).add(paragraph);
		const renderer = new engine.Renderer().add(narrow).add(wide);
		const { pages } = await snapshot(renderer);
		const lines = pages[0].items.filter((item) => item.text.trim());
		expect(lines.length).toBeGreaterThan(2);
		expect(lines.at(-1)?.text).toBe('One two three four five six seven eight');
		for (const line of lines.slice(0, -1))
			expect(line.width).toBeLessThanOrEqual(70);
		narrow.add(new Text('Added'));
		const second = await snapshot(renderer);
		expect(
			second.pages[0].items.filter((item) => item.text === 'Added'),
		).toHaveLength(1);
	});
	it('accepts the same definition in decorations, body and explicit pages', async () => {
		const label = new Text('Repeated');
		const renderer = new engine.Renderer().setHeader(label).add(label);
		if (renderer instanceof jspdf.Renderer)
			renderer
				.setFooter(() => label, { height: 30 })
				.addPage(async () => label);
		else renderer.setFooter(label, { height: 30 }).addPage(label);
		const { pages } = await snapshot(renderer);
		expect(pages).toHaveLength(2);
		for (const page of pages)
			expect(
				page.items.filter((item) => item.text === 'Repeated'),
			).toHaveLength(3);
	});
});
