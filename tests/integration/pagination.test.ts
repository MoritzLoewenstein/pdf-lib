import assert from 'node:assert/strict';
import { getDocument, OPS } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { expect, it } from 'vitest';
import {
	Column,
	Delta,
	Image,
	Node,
	Page,
	PageBreak,
	Paragraph,
	Ref,
	Row,
	Text,
	type TextSettings,
} from '../../index.ts';
import * as typst from '../../typst.ts';
import { Renderer } from '../../typst.ts';
import { extractPdfSnapshot } from '../regression/extract-pdf-snapshot.ts';
import { renderPdf } from '../render-pdf.ts';

import { firstPage, testEngines } from './helpers.ts';

testEngines(
	'$name resolves inline page fields in repeating decorations',
	async ({ engine }) => {
		const renderer = new engine.Renderer();
		renderer.setHeader(
			new Paragraph([
				{ text: 'P' },
				{ text: Ref.page({ minDigits: 1 }), fontWeight: 'bold' },
				{ text: '/' },
				{ text: Ref.pages() },
			]),
		);
		renderer.setFooter(
			new Row([
				new Text(['T', Ref.page(), '/', Ref.pages()], { width: 100 }),
				new Text(['N', Ref.page({ minDigits: 3 }), '/', Ref.pages()], {
					width: 100,
				}),
			]),
		);
		for (let i = 0; i < 10; i++) {
			if (i) renderer.add(new PageBreak());
			renderer.add(new Text('Body'));
		}
		const { pages } = await extractPdfSnapshot(await renderPdf(renderer));
		expect(pages).toHaveLength(10);
		for (const { pageNumber, items } of pages) {
			const text = items
				.map((item) => item.text)
				.join('')
				.replace(/\s/g, '');
			expect(text).toContain(`P${pageNumber}/10`);
			expect(text).toContain(
				`T${pageNumber === 10 ? '10' : `0${pageNumber}`}/10`,
			);
			expect(text).toContain(
				`N${pageNumber === 10 ? '010' : `00${pageNumber}`}/10`,
			);
		}
	},
);

testEngines(
	'$name rejects misplaced and overflowing page fields',
	async ({ engine }) => {
		const field = Ref.page({ minDigits: 4 });
		const body = await new engine.Renderer()
			.add(new Text([field]))
			.toArrayBuffer();
		expect(body.diagnostics.errors[0]?.code).toBe('invalid-nesting');
		for (const footer of [
			new Text([field], { width: 6 }),
			new Paragraph([{ text: field }], { width: 6 }),
		]) {
			const result = await new engine.Renderer()
				.setFooter(footer)
				.add(new Text('Body'))
				.toArrayBuffer();
			expect(result.diagnostics.errors[0]?.code).toBe('horizontal-overflow');
		}
	},
);

it('resolves a static page counter without a Typst pagination query', async () => {
	const renderer = new Renderer();
	renderer.setFooter(new Text([Ref.page(), '/', Ref.pages()]));
	renderer.add(new Text('One'), new PageBreak(), new Text('Two'));
	const { pdf, metrics } = await renderer.toArrayBuffer();
	assert(pdf);
	expect(metrics.typstCompilerCalls).toBe(1);
	expect((await firstPage(new Uint8Array(pdf))).text).toContain('1/2');
});

it('renders padded Typst text tracks without a separate height query', async () => {
	const renderer = new Renderer({ lang: 'en' });
	const cell: TextSettings = {
		width: 100,
		padding: 9,
		backgroundColor: '#eef2fc',
	};
	renderer.add(
		new Row([new Text('Short', cell), new Text('First\nSecond', cell)], {
			alignItems: 'stretch',
		}),
	);
	const { pdf, metrics } = await renderer.toUint8Array();
	assert(pdf);
	expect((await firstPage(pdf)).text).toContain('Second');
	expect(metrics.typstCompilerCalls).toBe(1);
});

it('flows a node-built German report across pages and numbers an explicit landscape page', async () => {
	const renderer = new Renderer({
		lang: 'de',
		marginLeft: 36,
		marginBottom: 18,
	});
	const header = new Row({ width: 490, paddingTop: 12 }).add(
		new Text('Berichtskopf'),
		new Image(new URL('../../images/logo.png', import.meta.url).href, {
			width: 64,
			height: 'auto',
		}),
	);
	const custom = new typst.CustomNode((layout) => {
		const placed = layout(header);
		const renderHeader = placed.render.bind(placed);
		placed.render = (x, y, last) =>
			renderHeader(x + renderer.pageWidth - (210 * 72) / 25.4, y, last);
		return placed;
	});
	renderer.setHeader(custom, { marginBottom: 10 });
	renderer.setFooter(
		({ pageNumber, totalPages }) =>
			new Text(`Seite ${pageNumber} von ${totalPages}`),
	);
	const paragraphs = Array.from({ length: 54 }, (_, i) => ({
		insert: `Absatz ${i + 1}: Die Dokumentationsrichtlinien beschreiben alle Änderungen und Ergänzungen.\n`,
	}));
	renderer.add(
		new Column({ breakInside: 'auto', width: 495 }).add(
			new Delta(
				[
					{ insert: 'Monatsübersicht' },
					{ insert: '\n', attributes: { header: 2 } },
					{
						insert: 'Änderungen',
						attributes: {
							bold: true,
							italic: true,
							color: '#286',
							link: 'https://example.org/',
						},
					},
					{ insert: ' und Ergänzungen zur Dokumentation.\n' },
					...paragraphs,
				],
				{
					width: 490,
					paddingLeft: 12,
					paddingRight: 12,
					textAlign: 'justify',
					backgroundColor: '#e0eeee',
				},
			),
			new PageBreak(),
			new Text('Nächster Abschnitt'),
		),
	);
	renderer.addPage(
		async () => new Text(`Übersichtsplan ${renderer.pageWidth.toFixed(2)} pt`),
		{ size: 'a4 landscape' },
	);
	const task = getDocument({
		data: new Uint8Array(await renderPdf(renderer)),
	});
	try {
		const pdf = await task.promise;
		expect(pdf.numPages).toBeGreaterThanOrEqual(4);
		const pages = await Promise.all(
			Array.from({ length: pdf.numPages }, (_, i) => pdf.getPage(i + 1)),
		);
		const items = await Promise.all(
			pages.map(async (page) =>
				(await page.getTextContent()).items.filter((item) => 'str' in item),
			),
		);
		const strings = items.map((page) =>
			page
				.map((item) => item.str)
				.join(' ')
				.replace(/\s+/g, ' '),
		);
		for (const [i, text] of strings.entries()) {
			expect(text).toContain('Berichtskopf');
			expect(text).toContain(`Seite ${i + 1} von ${pdf.numPages}`);
		}
		expect(strings[0]).toContain('Monatsübersicht');
		expect(
			(await pages[0].getAnnotations()).map((annotation) => annotation.url),
		).toContain('https://example.org/');
		expect((await pages[0].getOperatorList()).fnArray).toContain(
			OPS.paintImageXObject,
		);
		expect(
			strings
				.slice(0, -2)
				.join(' ')
				.match(/Absatz \d+:/g),
		).toEqual(paragraphs.map(({ insert }) => `${insert.split(':')[0]}:`));
		expect(strings.at(-2)).toContain('Nächster Abschnitt');
		expect(strings.at(-1)).toContain('Übersichtsplan 841.89 pt');
		const landscape = pages.at(-1);
		assert(landscape);
		expect(landscape.view[2]).toBeGreaterThan(landscape.view[3]);
		const firstHeader = items[0].find((item) => item.str === 'Berichtskopf');
		const lastHeader = items
			.at(-1)
			?.find((item) => item.str === 'Berichtskopf');
		const heading = items[0].find((item) => item.str === 'Monatsübersicht');
		assert(firstHeader && lastHeader && heading);
		expect(firstHeader.transform[5] - heading.transform[5]).toBeGreaterThan(
			heading.height,
		);
		expect(lastHeader.transform[4]).toBeGreaterThan(240);
	} finally {
		await task.destroy();
	}
});

for (const delta of [false, true])
	testEngines(
		`$name honors a fitting page break before Delta=${delta} without a trailing blank page`,
		async ({ engine }) => {
			const renderer = new engine.Renderer();
			renderer.add(
				new Column({ width: 200 }).add(new Text('FIRST', { width: 200 })),
			);
			renderer.add(new PageBreak());
			if (delta) {
				renderer.add(
					new Delta({ ops: [{ insert: 'SECOND\n' }] }, { width: 200 }),
				);
			} else {
				renderer.add(
					new Column({
						width: 200,
					}).add(new Text('SECOND', { width: 200 })),
				);
			}
			renderer.add(new PageBreak());
			const { pages } = await extractPdfSnapshot(await renderPdf(renderer));
			expect(pages.map((page) => page.items.map((item) => item.text))).toEqual([
				['FIRST'],
				['SECOND'],
			]);
		},
	);

testEngines(
	'$name keeps a custom landscape page between normally paginated letter pages',
	async ({ engine }) => {
		const renderer = new engine.Renderer({
			size: 'letter',
			marginTop: 0,
			marginBottom: 24,
			marginLeft: 24,
			marginRight: 24,
		});
		renderer.setHeader(new Text('HEADER', { width: 180 }), {
			marginBottom: 8,
		});
		renderer.setFooter(
			({ pageNumber, totalPages }) =>
				new Text(`Page ${pageNumber}/${totalPages}`, {
					width: 180,
				}),
			{ marginTop: 8 },
		);
		renderer.add(
			new Text('BEFORE', {
				width: 180,
			}),
		);
		renderer.addPage(
			async () =>
				new Text('PLAN', {
					width: renderer.contentWidth,
					textAlign: 'right',
				}),
			{ size: '12in 7in' },
		);
		for (const label of ['AFTER', 'CONTINUED', 'OVERFLOW']) {
			renderer.add(
				new Column({
					width: 180,
					minHeight: '110mm',
					breakInside: 'avoid',
				}).add(new Text(label, { width: 180 })),
			);
		}

		const { pages } = await extractPdfSnapshot(await renderPdf(renderer));
		expect(pages.map(({ width, height }) => width > height)).toEqual([
			false,
			true,
			false,
			false,
		]);
		for (const [
			{ width, height },
			[expectedWidth, expectedHeight],
		] of pages.map(
			(page, i) => [page, i === 1 ? [864, 504] : [612, 792]] as const,
		)) {
			expect(width).toBeCloseTo(expectedWidth, 1);
			expect(height).toBeCloseTo(expectedHeight, 1);
		}
		expect(
			pages.map(({ items }) =>
				items.map(({ text }) => text.trim()).filter(Boolean),
			),
		).toEqual([
			['HEADER', 'BEFORE', 'Page 1/4'],
			['HEADER', 'PLAN', 'Page 2/4'],
			['HEADER', 'AFTER', 'CONTINUED', 'Page 3/4'],
			['HEADER', 'OVERFLOW', 'Page 4/4'],
		]);
		const plan = pages[1].items.find(({ text }) => text === 'PLAN');
		assert(plan);
		expect(pages[1].width - plan.x - plan.width).toBeCloseTo(24, 0);
		const footer = pages[0].items.at(-1);
		assert(footer);
		for (const page of pages) {
			expect(page.items.at(-1)?.y).toBeCloseTo(footer.y, 1);
		}
	},
);

it('checks explicit Typst page bodies against their own widths and heights', async () => {
	const renderer = new Renderer({ margin: 0 });
	for (const [width, height] of [
		[120, 140],
		[120, 30],
		[800, 30],
	])
		renderer.addPage(new Text('Long body text '.repeat(6)), {
			size: [width, height],
		});
	const { pdf, diagnostics } = await renderer.toArrayBuffer();
	expect(pdf).toBeNull();
	expect(diagnostics.errors).toMatchObject([
		{ code: 'vertical-overflow', path: 'explicitPage[2]' },
	]);
});

it('checks repeated nested Typst labels against each column width', async () => {
	const renderer = new Renderer({ margin: 0 });
	const label = new Text('Station Station', { fontSize: 12 });
	const columns = [110, 50, 110].map(
		(width) => new Column([label], { width, height: 24 }),
	);
	renderer.addPage(new Page([new Row(columns, { width: 270 })]));
	const { pdf, diagnostics } = await renderer.toArrayBuffer();
	expect(pdf).toBeNull();
	const middle = 'explicitPage[1].children[0].children[1]';
	expect(diagnostics.errors).toMatchObject([
		{ code: 'vertical-overflow', path: middle },
		{ code: 'vertical-overflow', path: `${middle}.children[0]` },
	]);
});

it('keeps different line heights separate when measuring the same wrapped Typst label', async () => {
	const renderer = new Renderer({ margin: 0 });
	// At 12 pt two lines fit in 40 pt with normal leading, but not at double spacing.
	for (const lineHeight of [1.2, 2, 1.2]) {
		renderer.addPage(
			new Text('Station Station', { fontSize: 12, lineHeight }),
			{
				size: [50, 40],
			},
		);
	}
	const { pdf, diagnostics } = await renderer.toArrayBuffer();
	expect(pdf).toBeNull();
	expect(diagnostics.errors).toMatchObject([
		{ code: 'vertical-overflow', path: 'explicitPage[2]' },
	]);
});

it('reports dynamic Typst footer overflow only on pages where the text wraps', async () => {
	const renderer = new Renderer({ marginLeft: 20, marginRight: 20 });
	renderer.setFooter(
		({ totalPages }) =>
			new Text(totalPages === 1 ? 'Sample' : 'Long footer text '.repeat(5)),
		{ height: 20 },
	);
	for (const width of [180, 800, 180])
		renderer.addPage(new Text('Body'), { size: [width, 900] });

	const { pdf, diagnostics } = await renderer.toArrayBuffer();
	expect(pdf).toBeNull();
	expect(diagnostics.errors).toMatchObject([
		{ code: 'vertical-overflow', path: 'footer[1]' },
		{ code: 'vertical-overflow', path: 'footer[3]' },
	]);
});

it('sizes a Typst page callback with decorations measured for its exact dimensions', async () => {
	const renderer = new Renderer({ marginTop: 20, marginBottom: 15 });
	renderer.setHeader(new Text('HEADER', { height: '16mm' }), {
		marginBottom: 8,
	});
	renderer.setFooter(
		({ pageNumber, totalPages }) =>
			new Text(`Page ${pageNumber}/${totalPages}`, {
				height: renderer.contentWidth > 700 ? '26mm' : '12mm',
			}),
		{ marginTop: 6 },
	);
	renderer.add(new Text('COVER'));
	renderer.addPage(
		async () => {
			await Promise.resolve();
			// Header and wider-page footer are 16 mm and 26 mm; both pages are portrait.
			expect(renderer.totalPageMargins).toBeCloseTo(
				((16 + 26) * 72) / 25.4 + 49,
				2,
			);
			return new Text('PLAN', {
				width: renderer.contentWidth,
				height: renderer.contentHeight,
			});
		},
		{ size: [800, 900] },
	);

	const { pages } = await extractPdfSnapshot(await renderPdf(renderer));
	expect(
		pages.map(({ width, height, items }) => [
			width > height,
			items.map(({ text }) => text).filter(Boolean),
		]),
	).toEqual([
		[false, ['HEADER', 'COVER', 'Page 1/2']],
		[false, ['HEADER', 'PLAN', 'Page 2/2']],
	]);
});

testEngines(
	'$name uses a custom first page and inherits the renderer size when addPage omits it',
	async ({ engine }) => {
		const renderer = new engine.Renderer({ size: 'legal landscape' });
		renderer.addPage(new Text('COVER', { width: 180 }), {
			size: ['5in', 540],
		});
		renderer.addPage(new Text('PLAN', { width: 180 }));
		renderer.setEndOfDocument(new Text('END', { width: 180 }));

		const { pages } = await extractPdfSnapshot(await renderPdf(renderer));
		expect(
			pages.map(({ width, height, items }) => [
				Math.round(width),
				Math.round(height),
				items.map(({ text }) => text),
			]),
		).toEqual([
			[360, 540, ['COVER']],
			[1008, 612, ['PLAN']],
			[1008, 612, ['END']],
		]);
	},
);

testEngines(
	'$name rejects content that fits in portrait but not on the explicit landscape page with its footer',
	async ({ engine }) => {
		const renderer = new engine.Renderer();
		renderer.setFooter(new Text('FOOTER', { width: 180 }), {
			height: 40,
		});
		renderer.addPage(new Column({ width: 180, minHeight: '200mm' }), {
			size: 'a4 landscape',
		});
		const { pdf, diagnostics } = await renderer.toArrayBuffer();
		expect(pdf).toBeNull();
		expect(diagnostics.errors).toMatchObject([
			{ code: 'vertical-overflow', path: 'explicitPage[1]' },
		]);
	},
);

testEngines(
	'$name rejects oversized content on a single explicit page',
	async ({ engine }) => {
		const renderer = new engine.Renderer();
		renderer.addPage(new Node({ height: 624 }), {
			size: 'a4 landscape',
		});
		const { pdf, diagnostics } = await renderer.toArrayBuffer();
		expect(pdf).toBeNull();
		expect(diagnostics.errors).toMatchObject([
			{ code: 'vertical-overflow', path: 'explicitPage[1]' },
		]);
	},
);

for (const width of [200, 'fit-content'] as const)
	testEngines(
		`$name renders standalone body, header and footer text with width ${width}`,
		async ({ engine }) => {
			const renderer = new engine.Renderer({
				marginBottom: 24,
				marginLeft: 24,
			});
			renderer.setHeader(new Text('HEADER', { width }), {
				marginBottom: 8,
			});
			renderer.add(new Text('BODY', { width }));
			renderer.setFooter(new Text('FOOTER', { width }), {
				marginTop: 8,
			});
			const { pageCount, pages } = await extractPdfSnapshot(
				await renderPdf(renderer),
			);
			expect(pageCount).toBe(1);
			const items = pages[0].items.filter((item) => item.text.trim());
			expect(items.map((item) => item.text)).toEqual([
				'HEADER',
				'BODY',
				'FOOTER',
			]);
			const [header, body, footer] = items;
			expect(header.y).toBeGreaterThan(body.y);
			expect(body.y).toBeGreaterThan(footer.y);
		},
	);
