import { getDocument, OPS } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { expect, it } from 'vitest';
import {
	type AutoLinkBehavior,
	Column,
	Delta,
	type DeltaOperation,
	Node,
	Page,
	Paragraph,
	Row,
	Text,
} from '../../index.ts';
import { Renderer as JsPdfRenderer } from '../../jspdf.ts';
import { Renderer } from '../../typst.ts';
import { deltaToTypst, renderTypst } from '../../typst-util.ts';
import { extractPdfSnapshot } from '../regression/extract-pdf-snapshot.ts';
import { renderPdf } from '../render-pdf.ts';

import { firstPage, pdfFills, pdfStrokes, testEngines } from './helpers.ts';

it.each(['jspdf', 'typst'])(
	'preserves the explicit target on wrapped URL text in %s',
	async (backend) => {
		const url =
			'https://example.org/first-part/second-part/third-part/final-part';
		const ops = [{ insert: url, attributes: { link: url } }];
		let data: ArrayBuffer;
		if (backend === 'jspdf') {
			const renderer = new JsPdfRenderer();
			data = await renderPdf(renderer.add(new Delta(ops, { width: 125 })));
		} else {
			const renderer = new Renderer();
			data = await renderPdf(renderer.add(new Delta(ops, { width: 125 })));
		}
		const { items, links } = await firstPage(new Uint8Array(data));
		const lines = new Set(
			items
				.filter(({ str }) => str.trim())
				.map(({ transform }) => transform[5]),
		);
		expect(lines.size).toBeGreaterThan(1);
		expect(links).toEqual(Array.from(lines, () => url));
	},
);

testEngines(
	'$name excludes outer Delta spacing from the linked box in rows and vertical flow',
	async ({ engine }) => {
		for (const row of [true, false]) {
			const renderer = new engine.Renderer({ size: [200, 200], margin: 10 });
			const delta = new Delta([{ insert: row ? 'A' : 'A\n\n' }], {
				width: 80,
				paragraph: { marginTop: 15, marginBottom: 15 },
				backgroundColor: '#f00',
				href: 'https://example.org/',
			});
			renderer.add(row ? new Row([delta]) : delta, new Text('End'));
			const { annotations, items, operations } = await firstPage(
				new Uint8Array(await renderPdf(renderer)),
			);
			expect(annotations).toHaveLength(1);
			const [left, bottom, right, top] = annotations[0].rect;
			expect([left, right, top]).toEqual([10, 90, 190]);
			const line = 12 * 1.4;
			expect(top - bottom).toBeCloseTo(line, 2);
			const fill = pdfFills(operations).find(
				({ color }) => color === '#ff0000',
			);
			expect(fill?.bounds).toEqual([
				left,
				expect.closeTo(bottom, 2),
				right,
				top,
			]);
			const [a, end] = items.filter((item) => item.str.trim());
			expect(a.transform[5] - end.transform[5]).toBeCloseTo(
				row ? line : 2 * line + 15,
				2,
			);
		}
	},
);

testEngines(
	'$name links the entire stretched cell on each row fragment',
	async ({ engine }) => {
		const renderer = new engine.Renderer({ size: [180, 190], margin: 10 });
		const href = 'https://example.org/';
		renderer.add(
			new Node({ height: 100 }),
			new Row([
				new Text('X', { width: 60, href, backgroundColor: '#f00' }),
				new Text('A\nB\nC\nD\nE\nF', { width: 80 }),
			]),
		);
		const task = getDocument({
			data: new Uint8Array(await renderPdf(renderer)),
		});
		try {
			const pdf = await task.promise;
			expect(pdf.numPages).toBe(2);
			for (const [i, top] of [80, 180].entries()) {
				const page = await pdf.getPage(i + 1);
				const annotations = await page.getAnnotations();
				expect(annotations).toMatchObject([{ url: href }]);
				const [left, bottom, right, y] = annotations[0].rect;
				expect([left, right, y]).toEqual([10, 70, top]);
				const fill = pdfFills(await page.getOperatorList()).find(
					({ color }) => color === '#ff0000',
				);
				expect(fill?.bounds).toEqual([
					left,
					expect.closeTo(bottom, 2),
					right,
					top,
				]);
				expect(top - bottom + 0.001).toBeGreaterThanOrEqual(
					(i === 0 ? 4 : 2) * 16.8,
				);
			}
		} finally {
			await task.destroy();
		}
	},
);

testEngines(
	'$name keeps row pagination and text positions independent of href',
	async ({ engine }) => {
		for (const count of [6, 28]) {
			const lines = Array.from({ length: count }, (_, i) => `Line ${i}`);
			async function positions(href?: string) {
				const renderer = new engine.Renderer({ size: [240, 280], margin: 10 });
				const text = new Text(lines.join('\n'), {
					width: 80,
					href,
					alignSelf: count === 28 ? 'start' : 'stretch',
				});
				renderer.add(
					new Node({ height: 180 }),
					new Row(
						count === 28
							? [text, new Text('B', { width: 60, alignContent: 'end' })]
							: [text],
						{ padding: 4 },
					),
				);
				const { pages } = await extractPdfSnapshot(await renderPdf(renderer));
				return pages.map((page) =>
					page.items
						.filter((item) => item.text.startsWith('Line'))
						.map(({ text, x, y }) => ({ text, x, y })),
				);
			}
			const plain = await positions();
			expect(plain.flat().map((item) => item.text)).toEqual(lines);
			expect(await positions('https://example.org/')).toEqual(plain);
		}
	},
);

testEngines(
	'$name links the full page box and its stretched descendant separately',
	async ({ engine }) => {
		const renderer = new engine.Renderer({ size: [220, 200], margin: 10 });
		const href = 'https://example.org/';
		renderer.add(
			new Page(
				[
					new Row([
						new Text('Child', { width: 60, id: 'child', href }),
						new Node({ width: 40, height: 45 }),
					]),
					new Text('Other', { height: 20 }),
				],
				{ href: '#child', width: 160, height: 100, padding: 6, gap: 10 },
			),
		);
		const { annotations } = await firstPage(
			new Uint8Array(await renderPdf(renderer)),
		);
		expect(annotations).toHaveLength(2);
		expect(annotations.find((a) => a.dest)?.rect).toEqual([10, 90, 170, 190]);
		expect(annotations.find((a) => a.url === href)?.rect).toEqual([
			16, 139, 76, 184,
		]);
	},
);

testEngines(
	'$name links each column fragment including padding',
	async ({ engine }) => {
		const renderer = new engine.Renderer({ size: [220, 200], margin: 10 });
		const href = 'https://example.org/';
		renderer.add(
			new Column(
				Array.from({ length: 3 }, () => new Text('Content', { height: 60 })),
				{ padding: 5, href },
			),
		);
		const task = getDocument({
			data: new Uint8Array(await renderPdf(renderer)),
		});
		try {
			const pdf = await task.promise;
			expect(pdf.numPages).toBe(2);
			for (const [index, bottom] of [60, 120].entries()) {
				const page = await pdf.getPage(index + 1);
				expect(await page.getAnnotations()).toMatchObject([
					{ url: href, rect: [10, bottom, 210, 190] },
				]);
			}
		} finally {
			await task.destroy();
		}
	},
);

it.each(['jsPDF', 'Typst'])(
	'writes annotations only for parseable explicit links in %s',
	async (engine) => {
		const renderer = engine === 'jsPDF' ? new JsPdfRenderer() : new Renderer();
		renderer.add(new Text('https://example.org/plain'));
		renderer.add(
			new Text('FTP node', {
				href: ' ftp://example.org/node ',
			}),
		);
		renderer.add(new Text('Invalid node link', { href: '/relative' }));
		renderer.add(
			new Delta({
				ops: [
					{
						insert: 'FTP Delta\n',
						attributes: { link: 'ftp://example.org/delta' },
					},
					{
						insert: 'Invalid Delta link\n',
						attributes: { link: 'https://[' },
					},
				],
			}),
		);
		const { links } = await firstPage(
			new Uint8Array(await renderPdf(renderer)),
		);
		expect(links.sort()).toEqual([
			'ftp://example.org/delta',
			'ftp://example.org/node',
		]);
	},
);

it.each(['jspdf', 'typst', 'typst-util'])(
	'wraps linked words and styled list items within the available width in %s',
	async (backend) => {
		const link = 'https://example.org/abcdefghijklmnopqrstuvwxyz';
		const ops: DeltaOperation[] = [
			{ insert: link, attributes: { link } },
			{ insert: '\nAAAAAA' },
			{ insert: 'BBBB', attributes: { bold: true } },
			{ insert: 'CCCCCC' },
			{ insert: '\n', attributes: { list: 'ordered' } },
		];
		const Engine = backend === 'jspdf' ? JsPdfRenderer : Renderer;
		const data =
			backend === 'typst-util'
				? await renderTypst(
						`#set page(margin: 10pt)\n#block(width: 70pt)[${deltaToTypst(ops)}]`,
					)
				: new Uint8Array(
						await renderPdf(
							new Engine({ margin: 10 }).add(new Delta(ops, { width: 70 })),
						),
					);
		const { items, text, links, annotations, operations } =
			await firstPage(data);
		expect(text.join('').replaceAll(' ', '')).toBe(`${link}1.AAAAAABBBBCCCCCC`);
		for (const item of items)
			expect(item.transform[4] + item.width).toBeLessThanOrEqual(80.1);
		expect(new Set(links)).toEqual(new Set([link]));
		expect(new Set(annotations.map((a) => a.rect[1])).size).toBeGreaterThan(1);
		expect(
			operations.fnArray.some(
				(op, i) =>
					op === OPS.setFillRGBColor &&
					operations.argsArray[i][0] === '#1a0dab',
			),
		).toBe(true);
	},
);

testEngines(
	'$name annotates bare URLs without styling by default',
	async ({ engine }) => {
		const url =
			'https://example.org/first-part/second-part/third-part/final-part';
		const explicit = 'https://example.net/explicit';
		async function render(autoLinkBehavior?: AutoLinkBehavior) {
			const renderer = new engine.Renderer({ autoLinkBehavior });
			renderer.add(
				new Delta([{ insert: `(${url}).` }], {
					width: 125,
					linkStyle: { color: '#ff00ff' },
				}),
			);
			renderer.add(
				new Paragraph(
					[
						{ text: 'https://example.org/disabled ' },
						{ text: 'https://example.org/label', href: explicit },
					],
					{ autoLinkBehavior: 'none' },
				),
			);
			return firstPage(new Uint8Array(await renderPdf(renderer)));
		}
		const plain = await render();
		const disabled = await render('none');
		const styled = await render('link');
		expect(disabled.links).toEqual([explicit]);
		const automatic = plain.links.filter((link) => link !== explicit);
		expect(automatic.length).toBeGreaterThan(1);
		expect(automatic.every((link) => link === url)).toBe(true);
		expect(styled.links).toEqual(plain.links);
		const accentStrokes = (page: typeof plain) =>
			pdfStrokes(page.operations).filter(
				(stroke) => stroke.color === '#ff00ff',
			);
		expect(accentStrokes(plain)).toHaveLength(0);
		expect(accentStrokes(styled).length).toBeGreaterThan(1);
	},
);

it('lets deltaToTypst opt out of automatic annotations', async () => {
	const url = 'https://example.org/source';
	const ops = [{ insert: `(${url})` }];
	expect((await firstPage(await renderTypst(deltaToTypst(ops)))).links).toEqual(
		[url],
	);
	expect(
		(
			await firstPage(
				await renderTypst(deltaToTypst(ops, { autoLinkBehavior: 'none' })),
			)
		).links,
	).toEqual([]);
});

testEngines(
	'$name fits linked Delta images inside their margins and independent caps',
	async ({ engine }) => {
		const renderer = new engine.Renderer({ margin: '30pt 40pt' });
		const source = new URL('../../images/logo.png', import.meta.url).pathname;
		const link = 'https://example.org/logo';
		for (const [maxWidth, maxHeight] of [
			[180, 90],
			[120, 90],
			[180, 40],
		]) {
			renderer.add(
				new Delta(
					[
						{
							insert: { image: source },
							attributes: { width: 240, height: 100, link },
						},
					],
					{
						width: 240,
						paddingLeft: 10,
						paddingRight: 20,
						image: {
							margin: [11, '29pt', 7, 0],
							marginLeft: 17,
							maxWidth,
							maxHeight,
						},
					},
				),
			);
		}
		const { annotations, operations } = await firstPage(
			new Uint8Array(await renderPdf(renderer)),
		);
		expect(operations.fnArray).toContain(OPS.paintImageXObject);
		expect(annotations.map(({ url }) => url)).toEqual([link, link, link]);
		// The first image fits the available width (240 - 30 padding - 46 margin);
		// the others are limited by their explicit width and height respectively.
		for (const [i, width] of [164, 120, 96].entries()) {
			const [left, bottom, right, top] = annotations[i].rect;
			expect(left).toBeCloseTo(67, 2);
			expect(right - left).toBeCloseTo(width, 2);
			expect(top - bottom).toBeCloseTo((width * 100) / 240, 2);
			if (i > 0) expect(annotations[i - 1].rect[1] - top).toBeCloseTo(18, 2);
			else expect((297 * 72) / 25.4 - top).toBeCloseTo(41, 2);
		}
	},
);

testEngines(
	'$name applies link decorations unless the run overrides them',
	async ({ engine }) => {
		const renderer = new engine.Renderer();
		const href = 'https://example.com/';
		renderer.add(
			new Paragraph(
				[
					{ text: 'aaaa', href },
					{ text: 'bbbb', href, textDecorationLine: 'none' },
					{
						text: 'cccc',
						color: '#ff0000',
						textDecorationLine: 'underline line-through',
					},
				],
				{
					linkStyle: { color: '#0000ff', textDecorationLine: 'line-through' },
					textDecorationThickness: '2px',
				},
			),
		);
		const { operations, links } = await firstPage(
			new Uint8Array(await renderPdf(renderer)),
		);
		expect(links).toContain(href);
		const strokes = pdfStrokes(operations);
		expect(strokes.map((s) => s.color).sort()).toEqual([
			'#0000ff',
			'#ff0000',
			'#ff0000',
		]);
		for (const stroke of strokes) expect(stroke.thickness).toBeCloseTo(1.5, 2);
	},
);

testEngines(
	'$name grows thicker underlines away from the text',
	async ({ engine }) => {
		const renderer = new engine.Renderer();
		for (const textDecorationThickness of [undefined, 2]) {
			renderer.add(
				new Delta(
					[
						{
							insert: 'aaaa',
							attributes: { underline: true, color: '#ff0000' },
						},
					],
					{ fontSize: 16, textDecorationThickness },
				),
			);
		}
		const { items, operations } = await firstPage(
			new Uint8Array(await renderPdf(renderer)),
		);
		const baselines = items
			.filter(({ str }) => str === 'aaaa')
			.map(({ transform }) => transform[5]);
		const strokes = pdfStrokes(operations);
		expect(strokes).toHaveLength(2);
		for (const [i, stroke] of strokes.entries()) {
			expect(stroke.thickness).toBeCloseTo(i === 0 ? 0.8 : 2, 2);
			expect(baselines[i] - stroke.top).toBeCloseTo(0.8, 2);
			expect(stroke.color).toBe('#ff0000');
		}
	},
);
