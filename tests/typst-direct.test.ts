import { OPS } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { expect, it, vi } from 'vitest';
import {
	Cell,
	Column,
	Delta,
	Grid,
	H1,
	Link,
	Node,
	PageBreak,
	Ref,
	Row,
	Svg,
	Table,
	TableOfContents,
	Text,
} from '../index.ts';
import { exampleOptions } from '../playground/cases/index.ts';
import { lowWaterCase } from '../playground/cases/low-water.ts';
import { typographyCase } from '../playground/cases/typography.ts';
import { CustomNode, Renderer } from '../typst.ts';
import { Renderer as Direct, init } from '../typst-direct.ts';
import {
	firstPage,
	openPdf,
	pagePixels,
	pdfFills,
} from './integration/helpers.ts';
import { extractPdfSnapshot } from './regression/extract-pdf-snapshot.ts';
import { renderPdf } from './render-pdf.ts';

it.each([
	{ example: lowWaterCase, count: 5, label: 'SHADED CREVICES' },
	{ example: typographyCase, count: 3, label: 'BACK TO CONTENTS' },
])(
	'keeps $example.name on its intended pages with automatic margins and links',
	async ({ example, count, label }) => {
		const renderer = new Direct(exampleOptions);
		const now = new Date('2026-01-01T00:00:00Z');
		await example.build(renderer, {
			direct: true,
			now,
			nowIso: now.toISOString(),
			deterministic: true,
		});
		const { pages } = await extractPdfSnapshot(await renderPdf(renderer));
		expect(pages).toHaveLength(count);
		expect(pages[1].items.map((item) => item.text)).toContain(label);
	},
);

it('validates nested constraints before loading WASM', async () => {
	const renderer = new Direct({ wasmUrl: 'file:///must-not-load.wasm' });
	renderer.add(new Row([new Text('Invalid', { paddingLeft: -2 })]));
	const { pdf, diagnostics, metrics } = await renderer.toArrayBuffer();
	expect(pdf).toBeNull();
	expect(diagnostics.errors).toMatchObject([
		{ code: 'invalid-geometry', path: 'body[0].children[0]' },
	]);
	expect(metrics.typstCompilerCalls).toBe(0);
});

it('rejects layout callbacks before executing them, even in explicit pages and nested nodes', async () => {
	const renderer: Renderer = new Direct();
	const factory = vi.fn(() => new Text('Unexpected'));
	expect(() => renderer.addPage(factory)).toThrow(/page node/);
	renderer.addPage(new Text('Page'));
	expect(() => renderer.setHeader(factory)).toThrow(/Ref.page/);
	expect(() => renderer.setFooter(factory)).toThrow(/Ref.page/);
	expect(factory).not.toHaveBeenCalled();
	const custom = vi.fn((): never => {
		throw new Error('Unexpected');
	});
	for (const node of [
		new CustomNode(custom),
		new Link(custom, { href: '#intro' }),
		new TableOfContents(custom),
	]) {
		const result = await new Direct()
			.add(new Column([node]), new H1('Intro', { id: 'intro' }))
			.toArrayBuffer();
		expect(result.pdf).toBeNull();
		expect(result.metrics.typstCompilerCalls).toBe(0);
		expect(result.diagnostics.errors[0].message).toMatch(
			/Custom nodes|Ref.pageLink|TableOfContents settings/,
		);
	}
	expect(custom).not.toHaveBeenCalled();
});

it('reports both the overflowing child and its fixed-height parent in one call', async () => {
	const renderer = new Direct().add(
		new Column(
			[
				new Text('A', { width: 101, height: 40 }),
				new Text('B', { height: 40 }),
			],
			{ width: 110, padding: 5, height: 85 },
		),
	);
	const { pdf, diagnostics, metrics } = await renderer.toArrayBuffer();
	expect(pdf).toBeNull();
	expect(metrics.typstCompilerCalls).toBe(1);
	expect(diagnostics.errors).toMatchObject([
		{ code: 'horizontal-overflow', path: 'body[0][0].children[0]' },
		{ code: 'vertical-overflow', path: 'body[0][0]' },
	]);
});

it('resolves forward titles between explicit pages before the single handoff', async () => {
	const renderer = new Direct();
	renderer.addPage(
		new Column([new Text(Ref.title('#intro')), new TableOfContents()]),
	);
	renderer.addPage(new H1('Introduction', { id: 'intro' }));
	const { pdf, metrics } = await renderer.toArrayBuffer();
	expect(metrics.typstCompilerCalls).toBe(1);
	if (!pdf) throw new Error('Missing PDF');
	const { pages } = await extractPdfSnapshot(pdf);
	expect(
		pages[0].items.map((item) => item.text.trim()).filter(Boolean),
	).toEqual(['Introduction', 'Introduction', '2']);
});

it('keeps both outline links on target when the page number gains a digit', async () => {
	const renderer = new Direct({ lang: 'en' });
	renderer.add(new TableOfContents());
	for (let page = 2; page < 10; page++) {
		renderer.add(new PageBreak(), new Text('Body'));
	}
	renderer.add(new PageBreak(), new H1('Appendix'));
	const task = openPdf(new Uint8Array(await renderPdf(renderer)));
	try {
		const pdf = await task.promise;
		const first = await pdf.getPage(1);
		const { items } = await first.getTextContent();
		expect(
			items.flatMap((item) =>
				'str' in item && item.str.trim() ? [item.str.trim()] : [],
			),
		).toEqual(['Appendix', '10']);
		const links = await first.getAnnotations();
		expect(links).toHaveLength(2);
		for (const link of links) {
			expect(await pdf.getPageIndex(link.dest[0])).toBe(9);
		}
	} finally {
		await task.destroy();
	}
});

it('resolves intrinsic tracks, automatic footers and page references in one call', async () => {
	const renderer = new Direct({ size: [240, 160], margin: 10 });
	renderer.setFooter(new Text([Ref.page(), '/', Ref.pages()]));
	renderer.add(
		new Row([new Text('Label'), new Text('Description', { flex: 1 })]),
		new PageBreak(),
		new Text('End'),
	);
	const { pdf, totalPages, metrics } = await renderer.toArrayBuffer();
	expect(totalPages).toBe(2);
	expect(metrics.typstCompilerCalls).toBe(1);
	expect(metrics.renderPasses).toBe(1);
	if (!pdf) throw new Error('Missing PDF');
	const { pages } = await extractPdfSnapshot(pdf);
	expect(
		pages.map((page) => page.items.map((item) => item.text).join('')),
	).toEqual(['LabelDescription1/2', 'End2/2']);
});

it('keeps a forward page link and its localized description in sync with pagination', async () => {
	const renderer = new Direct({ lang: 'de' });
	renderer.setFooter(new Text([Ref.page(), '/', Ref.pages()]));
	renderer.add(
		new Text(['Ziel ', Ref.pageLink('#last', { minDigits: 2 })]),
		new PageBreak(),
		new Text('Ende', { id: 'last' }),
	);
	const task = openPdf(new Uint8Array(await renderPdf(renderer)));
	try {
		const pdf = await task.promise;
		const first = await pdf.getPage(1);
		const { items } = await first.getTextContent();
		expect(items.map((item) => ('str' in item ? item.str : '')).join('')).toBe(
			'Ziel 021/2',
		);
		const [link] = await first.getAnnotations();
		expect(link.contentsObj.str).toBe('Seite 2');
		expect(await pdf.getPageIndex(link.dest[0])).toBe(1);
	} finally {
		await task.destroy();
	}
});

it('reflows automatic page fields when the page count gains a digit', async () => {
	const renderer = new Direct();
	renderer.setFooter(new Text([Ref.page(), '/', Ref.pages()]));
	renderer.add(new Text(Ref.pageLink('#end')));
	for (let i = 2; i <= 10; i++) {
		renderer.add(
			new PageBreak(),
			new Text('Body', i === 10 ? { id: 'end' } : {}),
		);
	}
	const { pages } = await extractPdfSnapshot(await renderPdf(renderer));
	expect(pages).toHaveLength(10);
	expect(pages[0].items.map((item) => item.text).join('')).toBe('1001/10');
	expect(pages[9].items.map((item) => item.text).join('')).toBe('Body10/10');
});

it('pads explicit page counters while resolving a forward destination independently', async () => {
	const renderer = new Direct();
	renderer.setFooter(
		new Column([
			new Text([Ref.page({ minDigits: 3 }), ':', Ref.page(), '/', Ref.pages()]),
		]),
	);
	for (let page = 1; page <= 10; page++) {
		renderer.addPage(
			new Column([
				new Text(Ref.pageLink('#last')),
				new Text('Body', page === 10 ? { id: 'last' } : {}),
			]),
			{ size: [page % 2 ? 300 : 400, 240] },
		);
	}
	const { pages } = await extractPdfSnapshot(await renderPdf(renderer));
	expect(pages).toHaveLength(10);
	const content = pages.map((page) =>
		page.items.map((item) => item.text).join(''),
	);
	expect(content[0]).toBe('10Body001:01/10');
	expect(content[9]).toBe('10Body010:10/10');
});

it('rejects a resolved counter that would wrap inside an explicit footer', async () => {
	const renderer = new Direct();
	renderer.setFooter(new Text(Ref.pages(), { width: 8, fontSize: 12 }));
	for (let page = 0; page < 10; page++) renderer.addPage(new Text('Body'));
	const { pdf, diagnostics } = await renderer.toArrayBuffer();
	expect(pdf).toBeNull();
	expect(diagnostics.errors[0].code).toBe('horizontal-overflow');
});

it('keeps plain label widths, paragraph breaks and pagination across narrow regions', async () => {
	const render = async (renderer: Renderer) => {
		for (const width of [110, 169.5, 225]) {
			renderer.add(
				new Text('AV office 12.3', { width, fontWeight: 'bold' }),
				new Text('Hello there! '.repeat(12), { width, fontSize: 11 }),
				new Text('AV office file. Wide WWW and narrow iii. '.repeat(4), {
					width,
					fontSize: 10,
					lineHeight: 1.25,
				}),
			);
		}
		return extractPdfSnapshot(await renderPdf(renderer));
	};
	const options = { size: [260, 210] as const, margin: 15 };
	expect(await render(new Direct(options))).toEqual(
		await render(new Renderer(options)),
	);
});

it('matches tracked ligatures and aligned, trimmed lines in the bundled faces', async () => {
	const render = async (renderer: Renderer) => {
		// At 130.6 pt the last word fits only without a trailing tracking gap.
		for (const width of [105, 130.6, 225]) {
			renderer.add(
				new Text('office ff ft fft. Wide WWW and more text to break.', {
					width,
					fontSize: 10,
					letterSpacing: 0.5,
				}),
				new Text('Type\nAgxy office', {
					width,
					color: '#334455',
					fontWeight: 'bold',
					fontStyle: 'italic',
					textAlign: 'center',
					textBox: 'trim-both cap alphabetic',
					lineHeight: 1.8,
				}),
			);
		}
		return extractPdfSnapshot(await renderPdf(renderer));
	};
	expect(await render(new Direct())).toEqual(await render(new Renderer()));
});

it('centers filled line boxes and keeps English hyphenation when text wraps', async () => {
	const render = async (renderer: Renderer) => {
		renderer.add(
			new Row(
				[
					new Text('Type\nAgxy', {
						width: 100,
						fontSize: 16,
						textAlign: 'center',
						textBox: 'trim-both ex alphabetic',
						backgroundColor: '#b8f2df',
					}),
					new Text('An extraordinary illustration of typography', {
						width: 105,
						fontSize: 14,
						color: '#103c43',
					}),
				],
				{ alignItems: 'center', gap: 7 },
			),
			new Text('Hanging punctuation.', {
				width: 220,
				textAlign: 'right',
				fontWeight: 'bold',
			}),
		);
		return extractPdfSnapshot(await renderPdf(renderer));
	};
	expect(await render(new Direct(exampleOptions))).toEqual(
		await render(new Renderer(exampleOptions)),
	);
});

it('keeps sideways anchors and custom font baselines at different line heights', async () => {
	const render = async (renderer: Renderer) => {
		await renderer.addFont(
			new URL('./fixtures/DejaVuSerif-Bold.ttf', import.meta.url).href,
		);
		for (const textAlign of ['left', 'center', 'right'] as const) {
			renderer.add(
				new Text('Long label\nShort', {
					fontFamily: 'Source Sans 3',
					writingMode: 'sideways-lr',
					textAlign,
					width: 90,
					height: 145,
					padding: 7,
					lineHeight: 1.8,
				}),
				new Text('Chapter one\nReading type', {
					fontFamily: 'DejaVu Serif',
					fontWeight: 'bold',
					lineHeight: 1.25,
				}),
			);
		}
		return extractPdfSnapshot(await renderPdf(renderer));
	};
	expect(await render(new Direct(exampleOptions))).toEqual(
		await render(new Renderer(exampleOptions)),
	);
});

it('wraps styled paragraphs across runs and keeps one flowing flex cell across pages', async () => {
	const render = async (renderer: Renderer) => {
		for (const width of [90, 128.5, 230]) {
			renderer.add(
				new Delta(
					[
						{ insert: 'Sector 1: ', attributes: { bold: true } },
						{ insert: 'AV office file. Wide WWW and narrow iii.' },
						{ insert: ' Reviewed.\n', attributes: { italic: true } },
					],
					{ width, fontSize: 11 },
				),
			);
		}
		// The page fits ten lines. A lone final line must bring its predecessor.
		for (const [index, count] of [36, 11, 12].entries()) {
			if (index > 0) renderer.add(new PageBreak());
			const lines = Array.from({ length: count }, (_, i) => `Reading ${i}`);
			const text = new Text(lines.join('\n'), {
				width: 150,
				flex: 1,
				fontSize: 12,
				lineHeight: 1.5,
			});
			renderer.add(new Row([new Column([text], { flex: 1 })]));
		}
		return extractPdfSnapshot(await renderPdf(renderer));
	};
	const options = { size: [260, 210] as const, margin: 15 };
	expect(await render(new Direct(options))).toEqual(
		await render(new Renderer(options)),
	);
});

it('keeps graphemes and line breaks at the measured ellipsis boundary', async () => {
	const render = async (renderer: Renderer) => {
		for (const width of [54, 87.5, 138]) {
			const text =
				'AV office file e\u0301lan. Wide WWW and narrow iii. '.repeat(3);
			const style = { width, fontSize: 10, textOverflow: 'ellipsis' } as const;
			const plain = 'AV office file. Wide WWW and narrow iii. '.repeat(4);
			renderer.add(
				new Text(plain, { ...style, whiteSpace: 'nowrap' }),
				new Text(plain, { ...style, lineClamp: 2 }),
				new Text(plain, { ...style, height: 28 }),
				new Text(text, { ...style, whiteSpace: 'nowrap' }),
				new Text(text, { ...style, lineClamp: 2 }),
				new Text(text, { ...style, lineClamp: 3, textAlign: 'justify' }),
				new Text(`First\n${text}`, { ...style, height: 28 }),
			);
		}
		return extractPdfSnapshot(await renderPdf(renderer));
	};
	expect(await render(new Direct())).toEqual(await render(new Renderer()));
});

it('keeps the fill of each copy of a clamped line', async () => {
	const renderer = new Direct();
	const colors = ['#ba1245', '#1267ab'] as const;
	for (const color of colors) {
		renderer.add(
			new Text('AV office file. Wide WWW and narrow iii. '.repeat(5).trim(), {
				color,
				width: 160,
				fontSize: 10,
				lineClamp: 2,
				textOverflow: 'ellipsis',
			}),
		);
	}
	const { operations, text } = await firstPage(
		new Uint8Array(await renderPdf(renderer)),
	);
	expect(text.filter((line) => line.endsWith('…'))).toHaveLength(2);
	const fills = operations.fnArray.flatMap((op, i) =>
		op === OPS.setFillRGBColor ? [operations.argsArray[i][0]] : [],
	);
	for (const color of colors) expect(fills).toContain(color);
});

it('wraps a long word across styled runs and preserves intrinsic label widths', async () => {
	const render = async (renderer: Renderer) => {
		renderer.add(
			new Row([
				new Text('AV office', { fontWeight: 'bold' }),
				new Text('Remaining width', { flex: 1 }),
			]),
			new Delta(
				Array.from({ length: 6 }, (_, i) => ({
					insert: 'WWW',
					attributes: { bold: i % 2 === 0 },
				})),
				{ fontSize: 12, width: 90 },
			),
		);
		return extractPdfSnapshot(await renderPdf(renderer));
	};
	const options = { size: [180, 220] as const, margin: 15 };
	expect(await render(new Direct(options))).toEqual(
		await render(new Renderer(options)),
	);
});

it('preserves glyph clusters, cell tags and flex positions after a uniform table', async () => {
	const render = async (renderer: Renderer) => {
		renderer.add(
			new Table(
				['AV office', 'North 123', 'file', 'To West'].map(
					(label) => new Cell(label),
				),
				{
					gridTemplateColumns: [92, '1fr'],
					cell: { padding: 4, backgroundColor: '#eefedd' },
				},
			),
			new Column(
				[
					new Row([new Text('Station')], { flex: 1, alignItems: 'center' }),
					new Text('Reviewed', { flex: 2, fontSize: 15 }),
				],
				{ height: 109 },
			),
		);
		const pdf = await renderPdf(renderer);
		const page = await firstPage(new Uint8Array(pdf.slice(0)));
		const cell = {
			role: 'TD',
			children: [{ type: 'content', id: expect.any(String) }],
		};
		const row = { role: 'TR', children: [cell, cell] };
		expect(page.structure.children[0]).toMatchObject({
			role: 'Document',
			children: expect.arrayContaining([
				{ role: 'Table', children: [row, row] },
			]),
		});
		return extractPdfSnapshot(pdf);
	};
	expect(await render(new Direct())).toEqual(await render(new Renderer()));
});

it('preserves the fill bounds and reading order of padded grid cells', async () => {
	const render = async (renderer: Renderer) => {
		renderer.add(
			new Grid(
				(['25%', '75%'] as const).map(
					(width) =>
						new Cell(
							new Column(
								[
									new Row(
										[new Text('Plot'), new Text('27', { fontWeight: 'bold' })],
										{ width: 'fit-content', gap: 5 },
									),
									new Node({ width, height: 6, backgroundColor: '#006357' }),
								],
								{ padding: 6, gap: 4 },
							),
						),
				),
				{ gridTemplateColumns: ['1fr', '2fr'], gap: 7 },
			),
		);
		const page = await firstPage(new Uint8Array(await renderPdf(renderer)));
		const fills = pdfFills(page.operations).filter(
			(fill) => fill.color === '#006357',
		);
		return { fills, structure: page.structure };
	};
	const expected = await render(new Renderer());
	expect(expected.fills).toHaveLength(2);
	expect(await render(new Direct())).toEqual(expected);
});

it('lays out mixed grid labels, wrapping cells and unequal flex bases through the direct entry point', async () => {
	await init();
	const options = { size: [280, 370] as const, margin: 15 };
	const render = async (renderer: Renderer) => {
		renderer.add(
			new Grid(
				[
					new Cell(
						new Column([
							new Row(
								[new Text('Plot'), new Text('207', { fontWeight: 'bold' })],
								{ width: 'fit-content', gap: 7 },
							),
						]),
					),
				],
				{ gridTemplateColumns: ['1fr'] },
			),
			new Table(
				[
					new Cell('North access'),
					new Cell('A path through the woods. '.repeat(3)),
				],
				{ gridTemplateColumns: ['1fr', '2fr'], cell: { padding: 3 } },
			),
			new Column(
				[
					new Row([new Text('Station')], { flex: 1, alignItems: 'center' }),
					new Text('Review\ncompleted', { flex: 3 }),
				],
				{ height: 132, gap: 5, padding: 4 },
			),
			new Row(
				[
					new Text('A / B-C', { width: 'fit-content', fontWeight: 'bold' }),
					new Column([new Text('North'), new Text('South')], { width: 60 }),
					new Text('X + Y', { width: 45, textAlign: 'right' }),
				],
				{
					width: 247,
					gap: 7,
					justifyContent: 'space-between',
					alignItems: 'start',
				},
			),
			new Text('After the tallest column'),
		);
		return extractPdfSnapshot(await renderPdf(renderer));
	};
	expect(await render(new Direct(options))).toEqual(
		await render(new Renderer(options)),
	);
});

it('wraps repeated labels at each flex width and preserves their individual style', async () => {
	const render = async (renderer: Renderer) => {
		const label = 'Upper valley footpath';
		renderer.add(
			new Row(
				[
					new Text(label, { flex: 1 }),
					new Text(label, { flex: 2 }),
					new Text(label, { flex: 1, fontWeight: 'bold' }),
					new Text(label, { flex: 1, fontSize: 10, lineHeight: 1.8 }),
				],
				{ width: 430, gap: 5 },
			),
			new Text('After the row'),
		);
		return extractPdfSnapshot(await renderPdf(renderer));
	};
	expect(await render(new Direct())).toEqual(await render(new Renderer()));
});

it('rejects a row when the intrinsic label leaves no room for its flexible sibling', async () => {
	const renderer = new Direct().add(
		new Row(
			[
				new Text('The label must keep its full natural width'),
				new Text('B', { flex: 1 }),
			],
			{ width: 90, gap: 2 },
		),
	);
	const { pdf, diagnostics } = await renderer.toArrayBuffer();
	expect(pdf).toBeNull();
	expect(diagnostics.errors).toMatchObject([{ code: 'horizontal-overflow' }]);
});

it('reports the row path when intrinsic labels fit separately but not together', async () => {
	const { pdf, diagnostics } = await new Direct()
		.add(
			new Row([new Text('Station'), new Text('North')], {
				width: 50,
				gap: 8,
				justifyContent: 'start',
			}),
		)
		.toArrayBuffer();
	expect(pdf).toBeNull();
	expect(diagnostics.errors).toMatchObject([
		{ code: 'horizontal-overflow', path: 'body[0][0]' },
	]);
});

it('measures the same automatic header at each explicit page width', async () => {
	const renderer = new Direct({ margin: 12 });
	renderer.setHeader(
		new Text('An automatic header that wraps on narrow pages'),
	);
	for (const width of [190, 400, 190])
		renderer.addPage(new Text('Body'), { size: [width, 300] });
	const { pages } = await extractPdfSnapshot(await renderPdf(renderer));
	const y = pages.map(
		(page) => page.items.find((item) => item.text === 'Body')?.y,
	);
	expect(y[0]).toEqual(y[2]);
	expect(y[1]).toBeGreaterThan(y[0] ?? Infinity);
});

it('reloads artwork when a new direct document reuses the same asset path', async () => {
	for (const color of ['red', 'blue']) {
		const renderer = new Renderer({ direct: true, margin: 10 });
		renderer.add(
			new Svg(
				`<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><rect width="40" height="40" fill="${color}"/></svg>`,
				{ width: 40, height: 40 },
			),
		);
		const task = openPdf(new Uint8Array(await renderPdf(renderer)));
		try {
			const pixel = await pagePixels(await task.promise, 1);
			expect(pixel(30, 30)).toEqual(
				color === 'red' ? [255, 0, 0] : [0, 0, 255],
			);
		} finally {
			await task.destroy();
		}
	}
});

it('uses the physical page size for direct footers after flowing content', async () => {
	const renderer = new Renderer({ direct: true, size: [200, 300], margin: 10 });
	renderer.setFooter(
		({ pageNumber, totalPages }) =>
			new Text(`${pageNumber}/${totalPages} at ${renderer.contentWidth}`),
		{ height: 20 },
	);
	renderer.add(new Text('Start'), new PageBreak(), new Text('Next'));
	renderer.addPage(() => new Text(`Body ${renderer.contentHeight}`), {
		size: [300, 240],
	});
	const { pages } = await extractPdfSnapshot(await renderPdf(renderer));
	expect(
		pages.map(({ items }) => items.map((item) => item.text).filter(Boolean)),
	).toEqual([
		['Start', '1/3 at 180'],
		['Next', '2/3 at 180'],
		['Body 188', '3/3 at 280'],
	]);
});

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
