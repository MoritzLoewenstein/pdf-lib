import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { getDocument, OPS, Util } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { expect, expectTypeOf, it, vi } from 'vitest';
import {
	type AutoLinkBehavior,
	type BorderSettings,
	Cell,
	Column,
	Delta,
	type DeltaOperation,
	Grid,
	H1,
	H2,
	type HeadingStyle,
	Image,
	Node,
	type NodeSettings,
	OrderedList,
	Page,
	PageBreak,
	Paragraph,
	points,
	Ref,
	type RichText,
	Row,
	type RowSettings,
	Table,
	Text,
	type TextSettings,
	UnorderedList,
} from '../index.ts';
import * as jspdf from '../jspdf.ts';
import { Renderer as JsPdfRenderer } from '../jspdf.ts';
import { textOrientationCase } from '../playground/cases/text-orientation.ts';
import type { PdfTestEngine } from '../playground/cases/types.ts';
import { typstFontFaces } from '../shared/font-assets.ts';
import * as typst from '../typst.ts';
import { Renderer } from '../typst.ts';
import {
	createTypstRenderer,
	deltaToTypst,
	renderTypst,
} from '../typst-util.ts';
import { extractPdfSnapshot } from './regression/extract-pdf-snapshot.ts';
import { renderPdf } from './render-pdf.ts';

async function firstPage(data: Uint8Array) {
	const task = getDocument({
		data,
		standardFontDataUrl: new URL(
			'../node_modules/pdfjs-dist/standard_fonts/',
			import.meta.url,
		).pathname,
	});
	try {
		const page = await (await task.promise).getPage(1);
		const { items } = await page.getTextContent();
		const text = items.flatMap((item) =>
			'str' in item && item.str.trim() ? [item.str.trim()] : [],
		);
		const annotations = await page.getAnnotations();
		const operations = await page.getOperatorList();
		return {
			text,
			annotations,
			links: annotations.map((annotation) => annotation.url),
			operations,
			items: items.filter((item) => 'str' in item),
			structure: await page.getStructTree(),
		};
	} finally {
		await task.destroy();
	}
}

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

it('requires an integer minimum page digit count', () => {
	for (const minDigits of [1.5, 0, -1, NaN, Infinity])
		expect(() => Ref.page({ minDigits })).toThrow(/minDigits/);
});

testEngines(
	'$name collapses inherited paragraph margins and drops them at page starts',
	async ({ engine }) => {
		for (const height of [230, 69]) {
			const renderer = new engine.Renderer({
				size: [180, height],
				margin: 10,
				fontSize: 10,
				lineHeight: 2,
				paragraph: { marginTop: '4pt', marginBottom: 8 },
			});
			renderer.add(
				new Paragraph('A'),
				new Paragraph('B', { marginBottom: 0 }),
				new Paragraph('C', { marginTop: 0 }),
				new Delta([{ insert: 'D\nE\n\nF\n' }], {
					paragraph: { marginBottom: 0 },
				}),
				new Text('G'),
			);
			const { pages } = await extractPdfSnapshot(await renderPdf(renderer));
			const rows = pages.map((page) =>
				page.items.filter((item) => item.text.trim()),
			);
			expect(rows.map((row) => row.map((item) => item.text).join(''))).toEqual(
				height === 230 ? ['ABCDEFG'] : ['AB', 'CD', 'E', 'FG'],
			);
			for (const row of rows) expect(height - row[0].y).toBeCloseTo(23.12, 1);
			if (height === 230) {
				// Each line occupies 20pt, even at the boundary between nodes.
				let baseline = height - 23.12;
				for (const [i, advance] of [28, 20, 28, 24, 44, 20].entries()) {
					baseline -= advance;
					expect(rows[0][i + 1].y).toBeCloseTo(baseline, 1);
				}
			}
		}
	},
);

it.each(['jspdf', 'typst', 'typst-util'])(
	'uses font metrics and the larger adjacent paragraph or heading margin in %s',
	async (backend) => {
		const ops = [
			{ insert: 'A\nB\nTitle' },
			{ insert: '\n', attributes: { header: 1 } },
			{ insert: 'C\n' },
		];
		const options = {
			fontSize: 10,
			lineHeight: 1,
			paragraph: { marginTop: 4, marginBottom: '8px' as const },
			headings: { 1: { fontSize: 10, marginTop: 11, marginBottom: 2 } },
		};
		const renderer = backend === 'jspdf' ? new JsPdfRenderer() : new Renderer();
		const data =
			backend === 'typst-util'
				? await renderTypst(deltaToTypst(ops, options))
				: new Uint8Array(
						await renderPdf(renderer.add(new Delta(ops, options))),
					);
		const { items } = await firstPage(data);
		const lines = items.filter((item) => item.str.trim());
		expect(lines.map((line) => line.str.trim())).toEqual([
			'A',
			'B',
			'Title',
			'C',
		]);
		for (const [i, margin] of [6, 11, 4].entries())
			expect(lines[i].transform[5] - lines[i + 1].transform[5]).toBeCloseTo(
				10 + margin,
				2,
			);
	},
);

testEngines(
	'$name applies a text limit introduced by a header factory',
	async ({ engine }) => {
		const renderer = new engine.Renderer();
		renderer.setHeader(
			() =>
				new Text('One\nTwo\nThree', {
					height: 28,
					fontSize: 10,
					textOverflow: 'ellipsis',
				}),
		);
		renderer.add(new Text('Body'));
		const { text } = await firstPage(new Uint8Array(await renderPdf(renderer)));
		expect(text).toContain('Two…');
		expect(text).not.toContain('Three');
	},
);

testEngines(
	'$name rejects invalid line clamps and tracking lengths',
	async ({ engine }) => {
		for (const options of [
			{ lineClamp: 0 },
			{ lineClamp: 1.5 },
			{ lineClamp: Infinity },
			{ letterSpacing: NaN },
		]) {
			const renderer = new engine.Renderer();
			const { pdf, diagnostics } = await renderer
				.add(new Text('Title', options))
				.toUint8Array();
			expect(pdf).toBeNull();
			expect(diagnostics.errors[0]?.code).toBe('invalid-geometry');
		}
	},
);

it('Typst uses the shaped width for ellipsis even when individual letters are wider', async () => {
	const renderer = new Renderer({ fontSize: 12 });
	const prefix = 'AV'.repeat(24);
	const { width } = await renderer.measure(new Text(`${prefix}…`));
	const [a, v, marker] = await Promise.all(
		['A', 'V', '…'].map((char) => renderer.measure(new Text(char))),
	);
	expect((a.width + v.width) * 24 + marker.width).toBeGreaterThan(
		width + v.width,
	);
	renderer.add(
		new Text(`${prefix}WWWW`, {
			width: width + 0.01,
			whiteSpace: 'nowrap',
			textOverflow: 'ellipsis',
		}),
	);
	const { text } = await firstPage(new Uint8Array(await renderPdf(renderer)));
	expect(text.join('')).toBe(`${prefix}…`);
});

testEngines(
	'$name shows all complete lines before ellipsizing at the fixed height',
	async ({ engine }) => {
		const renderer = new engine.Renderer({ fontSize: 10, lineHeight: 1.4 });
		const prose = 'A long description with many words. '.repeat(15);
		renderer.add(
			new Text(prose, { height: 44, padding: 8, textOverflow: 'ellipsis' }),
		);
		renderer.add(
			new Text('First\nSecond', { height: 28, textOverflow: 'ellipsis' }),
		);
		renderer.add(new Text('A\nB\nC', { textOverflow: 'ellipsis' }));
		renderer.add(
			new Text('X\nY\nZ', {
				height: 27,
				lineClamp: 3,
				textOverflow: 'ellipsis',
			}),
		);
		renderer.add(new Text('Hidden', { height: 13, textOverflow: 'ellipsis' }));
		const { text } = await firstPage(new Uint8Array(await renderPdf(renderer)));
		expect(text).toEqual([
			expect.stringMatching(/^A long [^…]+$/),
			expect.stringMatching(/.+…$/),
			'First',
			'Second',
			'A',
			'B',
			'C',
			'X…',
		]);
	},
);

testEngines(
	'$name preserves hard breaks when the marker cannot fit or follows a blank line',
	async ({ engine }) => {
		const renderer = new engine.Renderer({ fontSize: 10, lineHeight: 1.4 });
		const blank = new Text('One\n\nThree', { width: 70, lineClamp: 2 });
		const narrow = new Text('A\nB\nC', { width: 8, lineClamp: 2 });
		const wrapped = new Text('A B C', { width: 8, lineClamp: 2 });
		for (const node of [blank, narrow, wrapped])
			expect((await renderer.measure(node)).height).toBeCloseTo(28, 2);
		renderer
			.add(blank)
			.add(narrow)
			.add(new Text('A\nB\nC', { width: 15, lineClamp: 2 }))
			.add(wrapped);
		const { text, items } = await firstPage(
			new Uint8Array(await renderPdf(renderer)),
		);
		expect(text).toEqual(['One', '…', 'A', 'A', '…', 'A']);
		const visible = items.filter((i) => i.str.trim());
		expect(visible[0].transform[5] - visible[1].transform[5]).toBeCloseTo(
			14,
			2,
		);
	},
);

testEngines(
	'$name preserves earlier soft breaks and fills clipped lines',
	async ({ engine }) => {
		const renderer = new engine.Renderer({ fontSize: 10 });
		renderer
			.add(new Text('Hi chocolate cake', { width: 42, lineClamp: 2 }))
			.add(
				new Text('Hi chocolate cake', {
					width: 42,
					lineClamp: 1,
					textOverflow: 'clip',
				}),
			);
		const { text } = await firstPage(new Uint8Array(await renderPdf(renderer)));
		expect(text).toEqual(['Hi', 'chocol…', 'Hi chocol']);
	},
);

testEngines(
	'$name keeps tracking during emergency wraps and bounds oversized glyphs',
	async ({ engine }) => {
		const renderer = new engine.Renderer({ fontSize: 10 });
		renderer
			.add(
				new Text('W'.repeat(14), { width: 42, letterSpacing: 2, lineClamp: 2 }),
			)
			.add(
				new Text('Hi chocolate cake', {
					width: 42,
					letterSpacing: 1,
					textOverflow: 'ellipsis',
				}),
			)
			.add(new Text('W', { width: 5, letterSpacing: 1, lineClamp: 1 }));
		const { items } = await firstPage(
			new Uint8Array(await renderPdf(renderer)),
		);
		const lines = new Map<number, string>();
		for (const item of items) {
			if (!item.str.trim()) continue;
			const y = item.transform[5];
			lines.set(y, (lines.get(y) ?? '') + item.str.replaceAll(' ', ''));
			expect(item.transform[4] + item.width).toBeLessThanOrEqual(36 + 42.01);
		}
		const rows = [...lines.values()];
		expect(rows.slice(0, 2)).toEqual(['WWWW', 'WWW…']);
		expect(items.find((item) => item.str.includes('W'))?.width).toBeCloseTo(
			37.44,
			2,
		);
		expect(rows.slice(2).join('')).toBe('Hichocolatecake');
		const failure = await new engine.Renderer({ fontSize: 10 })
			.add(new Text('W', { width: 5, letterSpacing: 1 }))
			.toUint8Array();
		expect(failure.diagnostics.errors[0]?.code).toBe('horizontal-overflow');
	},
);

it('jsPDF uses painted Helvetica advances for aligned and tracked truncation', async () => {
	for (const width of [65, 70]) {
		const renderer = new JsPdfRenderer({ fontSize: 10 });
		renderer.add(
			new Text('AV'.repeat(20), {
				fontFamily: 'Helvetica',
				width,
				letterSpacing: 0.5,
				textOverflow: 'ellipsis',
				...(width === 65
					? { whiteSpace: 'nowrap' }
					: { textAlign: 'right', lineClamp: 1 }),
			}),
		);
		const { items, text } = await firstPage(
			new Uint8Array(await renderPdf(renderer)),
		);
		expect(text.join('')).toMatch(/…$/);
		const right = Math.max(...items.map((i) => i.transform[4] + i.width));
		expect(right).toBeLessThanOrEqual(36 + width + 0.01);
		if (width === 70) expect(right).toBeCloseTo(36 + width, 2);
	}
});

testEngines(
	'$name fills the last visible line up to the next hard break',
	async ({ engine }) => {
		const renderer = new engine.Renderer({ fontSize: 10, lineHeight: 1.4 });
		const title = 'Hi chocolate cake';
		const width = 42;
		renderer.add(new Text(title, { width, lineClamp: 1 }));
		renderer.add(
			new Text(`Top\n${title}`, {
				width,
				height: 28,
				textOverflow: 'ellipsis',
			}),
		);
		renderer.add(new Text('Hi\nchocolate', { width, lineClamp: 1 }));
		renderer.add(
			new Text('Hi\nchocolate', { width, lineClamp: 1, textOverflow: 'clip' }),
		);
		renderer.add(new Text(title, { width: 10, lineClamp: 1 }));
		renderer.add(new Text(title, { width: 6, lineClamp: 1 }));
		const { text, items } = await firstPage(
			new Uint8Array(await renderPdf(renderer)),
		);
		expect(text).toEqual(['Hi choc…', 'Top', 'Hi choc…', 'Hi…', 'Hi', '…']);
		expect(
			items.find((item) => item.str === 'Hi choc…')?.width,
		).toBeLessThanOrEqual(width);
		expect(
			(await renderer.measure(new Text('Hi choco…'))).width,
		).toBeGreaterThan(width);
	},
);

testEngines(
	'$name limits wrapped lines without reserving space for short text',
	async ({ engine }) => {
		const renderer = new engine.Renderer({ fontSize: 10, lineHeight: 1.5 });
		const settings = {
			width: 80,
			lineClamp: 2,
		} as const;
		const long = new Text(
			'A simple sentence with enough words to cover several lines.',
			settings,
		);
		expect((await renderer.measure(long)).height).toBeCloseTo(30, 2);
		expect(
			(await renderer.measure(new Text('Short', settings))).height,
		).toBeCloseTo(15, 2);
		renderer.add(long);
		renderer.add(new Text('One\nTwo\nThree', { lineClamp: 2 }));
		renderer.add(
			new Text('One\nTwo', { ...settings, lineClamp: 1, height: 50 }),
		);
		renderer.add(new Text('Short', settings));
		const { text, items } = await firstPage(
			new Uint8Array(await renderPdf(renderer)),
		);
		expect(text).toEqual([
			expect.stringMatching(/^A simple/),
			expect.stringMatching(/…$/),
			'One',
			'Two…',
			'One…',
			'Short',
		]);
		for (const item of items) expect(item.width).toBeLessThanOrEqual(80.01);
	},
);

testEngines(
	'$name keeps explicit breaks in nowrap and only truncates on request',
	async ({ engine }) => {
		const settings = { width: 70, whiteSpace: 'nowrap', fontSize: 12 } as const;
		const label = 'A very long product name';
		const failure = await new engine.Renderer()
			.add(new Text(label, settings))
			.toUint8Array();
		expect(failure.diagnostics.errors[0]?.code).toBe('horizontal-overflow');
		const renderer = new engine.Renderer();
		renderer.add(
			new Text(`${label}\nOK`, { ...settings, textOverflow: 'ellipsis' }),
		);
		renderer.add(new Text(label, { ...settings, textOverflow: 'clip' }));
		const { text } = await firstPage(new Uint8Array(await renderPdf(renderer)));
		expect(text).toEqual([
			expect.stringMatching(/^A very.*…$/),
			'OK',
			expect.stringMatching(/^A very[^…]+$/),
		]);
	},
);

testEngines(
	'$name measures and paints transformed text with tracking only between letters',
	async ({ engine }) => {
		const renderer = new engine.Renderer();
		const plain = new Text('ABC');
		const tracked = new Text('abc', {
			letterSpacing: '2px',
			textTransform: 'uppercase',
		});
		const width = (await renderer.measure(plain)).width;
		expect((await renderer.measure(tracked)).width).toBeCloseTo(width + 3, 2);
		expect(
			(await renderer.measure(new Text('ABC', { letterSpacing: -1 }))).width,
		).toBeCloseTo(width - 2, 2);
		renderer
			.add(tracked)
			.add(plain)
			.add(new Text('a new DAY', { textTransform: 'capitalize' }))
			.add(new Text('MIXED', { textTransform: 'lowercase' }));
		const { items, text } = await firstPage(
			new Uint8Array(await renderPdf(renderer)),
		);
		expect(text.map((s) => s.replaceAll(' ', ''))).toEqual([
			'ABC',
			'ABC',
			'ANewDAY',
			'mixed',
		]);
		const visible = items.filter((i) => i.str.trim());
		expect(visible[0].width - visible[1].width).toBeCloseTo(3, 2);
	},
);

testEngines(
	'$name rejects line heights below one before layout',
	async ({ engine }) => {
		for (const lineHeight of [0.999, 0, -1, NaN, Infinity]) {
			expect(() => new engine.Renderer({ lineHeight })).toThrow(/lineHeight/);
			const label = new Text('A', { lineHeight });
			const renderer = new engine.Renderer();
			await expect(renderer.measure(label)).rejects.toThrow(/lineHeight/);
			const { pdf, diagnostics } = await renderer.add(label).toUint8Array();
			expect(pdf).toBeNull();
			expect(diagnostics.errors).toMatchObject([
				{
					code: 'invalid-geometry',
					message: expect.stringContaining('lineHeight'),
				},
			]);
		}
	},
);

it('rejects sub-unit line heights in standalone Delta conversion', () => {
	expect(() => deltaToTypst([{ insert: 'A' }], { lineHeight: 0.99 })).toThrow(
		/lineHeight/,
	);
});

testEngines(
	'$name inherits line height and applies local overrides',
	async ({ engine }) => {
		const renderer = new engine.Renderer({ fontSize: 10, lineHeight: 2 });
		const normal = new Text('top\nnext');
		const local = new Text('node\nlocal', { lineHeight: 2.5 });
		const height = (await renderer.measure(normal)).height;
		expect(height).toBeCloseTo(40, 2);
		expect((await renderer.measure(local)).height).toBeCloseTo(50, 2);
		const page = new Page({ gap: 7, alignItems: 'start' }).add(normal, local);
		expect((await renderer.measure(page)).height).toBeCloseTo(40 + 50 + 7, 2);
		renderer.add(
			page.add(
				new H2('Head\nmore', { fontSize: 10 }),
				new Paragraph('FIRST SECOND', { width: 40 }),
				new Delta([{ insert: 'THIRD FOURTH' }], { width: 45, lineHeight: 2.5 }),
				new Table([new Cell('FIFTH SIXTH')], { gridTemplateColumns: [50] }),
				new OrderedList(['SEVEN EIGHT'], { width: 60 }),
				new Delta(
					[{ insert: 'NINE TEN' }, { insert: '\n', attributes: { header: 1 } }],
					{ width: 60 },
				),
			),
		);
		const { items } = await firstPage(
			new Uint8Array(await renderPdf(renderer)),
		);
		const y = (label: string) => {
			const item = items.find((item) => item.str.trim().endsWith(label));
			assert(item, label);
			return item.transform[5];
		};
		for (const [a, b, advance] of [
			['top', 'next', 20],
			['node', 'local', 25],
			['Head', 'more', 20],
			['FIRST', 'SECOND', 20],
			['THIRD', 'FOURTH', 25],
			['FIFTH', 'SIXTH', 20],
			['SEVEN', 'EIGHT', 20],
			['NINE', 'TEN', 32],
		] as const)
			expect(y(a) - y(b)).toBeCloseTo(advance, 2);
	},
);

it('keeps the same line spacing when a fitted row label wraps', async () => {
	const renderer = new Renderer();
	const label = new Text('One two three four five six seven', { width: 60 });
	const row = new Row([label, new Text('B', { width: 40 })], {
		width: 100,
		breakInside: 'avoid',
	});
	const { height } = await renderer.measure(label);
	expect((await renderer.measure(row)).height).toBeCloseTo(height, 2);
});

it.each(['en', 'ar'])(
	'keeps tagged labels and row direction inside a %s grid cell',
	async (lang) => {
		const renderer = new Renderer({ lang, margin: 0 });
		const row = (width: number, a: string, b: string) =>
			new Row([new Text(a, { width: 60 }), new Text(b, { width: 40 })], {
				width,
				gap: 5,
				justifyContent: 'space-between',
			});
		const card = new Column([
			row(105, 'First', 'Next'),
			row(180, 'Third', 'Last'),
		]);
		renderer.add(new Grid([new Cell(card)], { gridTemplateColumns: ['1fr'] }));
		const { items, structure, text } = await firstPage(
			new Uint8Array(await renderPdf(renderer)),
		);
		expect(text).toEqual(['First', 'Next', 'Third', 'Last']);
		const x = (label: string) => {
			const item = items.find((item) => item.str === label);
			assert(item);
			return item.transform[4];
		};
		expect(x('Next') - x('First')).toBeCloseTo(lang === 'en' ? 65 : -45, 2);
		expect(x('Last') - x('Third')).toBeCloseTo(lang === 'en' ? 140 : -120, 2);
		expect(JSON.stringify(structure).match(/"role":"P"/g)).toHaveLength(4);
	},
);

it.each(['Text', 'Delta', 'Paragraph'] as const)(
	'resolves omitted justified %s widths against the body, parent and maxWidth',
	async (kind) => {
		const text =
			'Die Stadt plant neue Maßnahmen zur Klimawandelanpassung. Straßen und Plätze sollen auch an heißen Tagen nutzbar bleiben. ';
		for (const { parentWidth, maxWidth, expectedWidth } of [
			{ expectedWidth: 660 },
			{ maxWidth: 170, expectedWidth: 170 },
			{ parentWidth: 240, expectedWidth: 210 },
			{ parentWidth: 240, maxWidth: 170, expectedWidth: 170 },
			{ parentWidth: 180, maxWidth: 250, expectedWidth: 150 },
		]) {
			async function render(explicit: boolean) {
				const renderer = new jspdf.Renderer({
					lang: 'de-DE',
					size: [720, 180],
					marginLeft: 24,
					marginRight: 36,
					marginTop: 18,
					marginBottom: 22,
				});
				const settings = {
					...(explicit ? { width: expectedWidth } : {}),
					maxWidth,
					paddingLeft: 7,
					paddingRight: 13,
					textAlign: 'justify' as const,
				};
				const node =
					kind === 'Text'
						? new Text(text.repeat(12).trim(), settings)
						: kind === 'Delta'
							? new Delta(
									[
										{ insert: text.slice(0, 30), attributes: { bold: true } },
										{
											insert: text.slice(30, 70),
											attributes: { italic: true },
										},
										{ insert: `${text.slice(70)}${text.repeat(11).trim()}\n` },
									],
									settings,
								)
							: new Paragraph(text.repeat(12).trim(), settings);
				renderer.add(
					parentWidth
						? new Column({
								width: parentWidth,
								paddingLeft: 11,
								paddingRight: 19,
							}).add(node)
						: node,
				);
				const snapshot = await extractPdfSnapshot(await renderPdf(renderer));
				expect(
					(
						await renderer.measure(node, {
							width: parentWidth ? parentWidth - 30 : undefined,
						})
					).width,
				).toBe(expectedWidth);
				return snapshot;
			}
			const automatic = await render(false);
			const explicit = await render(true);
			expect(automatic.pages.length).toBeGreaterThan(1);
			expect(automatic).toEqual(explicit);
			const firstLine = automatic.pages[0].items.filter(
				(item) => item.y === automatic.pages[0].items[0].y,
			);
			const start = 24 + (parentWidth ? 11 : 0) + 7;
			expect(firstLine[0].x).toBeCloseTo(start, 1);
			expect(
				Math.max(...firstLine.map((item) => item.x + item.width)),
			).toBeCloseTo(start + expectedWidth - 20, 0);
		}
	},
);

it('keeps blank lines in jsPDF text height only when a glyph advances', async () => {
	const renderer = new jspdf.Renderer();
	for (const width of [90, 'fit-content'] as const) {
		const blank = new Text('\n\u200b\n', { width });
		const mixed = new Text('\n\u200bA\n', { width });
		expect((await renderer.measure(blank)).height).toBe(0);
		const reference = await renderer.measure(new Text('A\nA\nA', { width }));
		expect((await renderer.measure(mixed)).height).toBeCloseTo(
			reference.height,
			3,
		);
	}
});

it('reflows prepared jsPDF text when a new parent changes the available width', async () => {
	const renderer = new jspdf.Renderer();
	const text = new Text('A paragraph with several words');
	const wide = await renderer.measure(text, { width: 300 });
	const narrow = await renderer.measure(text, { width: 70 });
	expect(narrow.height).toBeGreaterThan(wide.height);
	expect(narrow.width).toBeLessThanOrEqual(70);
	expect(await renderer.measure(text, { width: 300 })).toEqual(wide);
});

it.each(['left', 'right', 'center'] as const)(
	'hyphenates %s-aligned Text at dictionary breaks with natural spacing',
	async (textAlign) => {
		for (const width of [105, 'fit-content'] as const) {
			const renderer = new jspdf.Renderer({
				lang: 'de-DE',
				size: [180, 70],
				marginLeft: 24,
				marginRight: 24,
				marginTop: 18,
				marginBottom: 22,
			});
			const node = new Text('AB Klimawandelanpassung\r\n\r\nEnde.', {
				width,
				maxWidth: 105,
				paddingLeft: 7,
				paddingRight: 13,
				fontFamily: 'courier',
				fontSize: 12,
				textAlign,
			});
			renderer.add(node);
			const { pages } = await extractPdfSnapshot(await renderPdf(renderer));
			expect(pages.length).toBeGreaterThan(1);
			const measured = await renderer.measure(node);
			expect(measured).not.toHaveProperty('lines');
			const single = await renderer.measure(new Text('AB', node.settings));
			expect(measured.height - single.height).toBeCloseTo(4 * 12 * 1.4, 2);
			if (width === 'fit-content') {
				expect(measured.width).toBeGreaterThanOrEqual(84.8);
				expect(measured.width).toBeLessThan(86);
			} else expect(measured.width).toBe(105);
			const items = pages.flatMap((page) => {
				const rows = new Map<number, (typeof page.items)[number][]>();
				for (const item of page.items) {
					const row = rows.get(item.y) ?? [];
					row.push(item);
					rows.set(item.y, row);
				}
				return [...rows.values()]
					.map((row) => ({
						text: row.map((item) => item.text).join(''),
						x: row[0].x,
						width:
							Math.max(...row.map((item) => item.x + item.width)) - row[0].x,
					}))
					.filter((item) => item.text.trim());
			});
			expect(items.map((item) => item.text)).toEqual([
				'AB Klima-',
				'wandelan-',
				'passung',
				'Ende.',
			]);
			for (const item of items) {
				// Courier advances 7.2 pt per character; alignment must not stretch spaces.
				const naturalWidth = item.text.length * 7.2;
				const slack = measured.width - 20 - naturalWidth;
				const offset =
					textAlign === 'right'
						? slack
						: textAlign === 'center'
							? slack / 2
							: 0;
				expect(item.width).toBeCloseTo(naturalWidth, 1);
				expect(item.x).toBeCloseTo(24 + 7 + offset, 1);
			}
		}
	},
);

it('keeps leading whitespace and unhyphenatable words within narrow Text widths', async () => {
	for (const text of ['  Klimawandelanpassung', '       ', 'XXXXXXXXXXXX']) {
		const renderer = new jspdf.Renderer({ lang: 'de-DE' });
		const node = new Text(text, {
			width: 17,
			fontFamily: 'courier',
			fontSize: 12,
		});
		renderer.add(node);
		const { items } = await firstPage(
			new Uint8Array(await renderPdf(renderer)),
		);
		expect(
			items
				.map((item) => item.str)
				.join('')
				.replace(/[-\s]/gu, ''),
		).toBe(text.replace(/\s/gu, ''));
		for (const item of items) expect(item.width).toBeLessThanOrEqual(17);
	}
});

it('measures styled Delta hyphens in their actual fonts and preserves links', async () => {
	for (const [width, firstLine] of [
		[57, 'Klima-'],
		[60, 'Klimawan-'],
	] as const) {
		const renderer = new jspdf.Renderer({ lang: 'de-DE', marginLeft: 24 });
		renderer.add(
			new Delta(
				[
					{
						insert: 'Klima',
						attributes: { bold: true, link: 'https://example.com' },
					},
					{
						insert: 'wandelanpassung',
						attributes: { italic: true, link: 'https://example.com' },
					},
				],
				{ width, fontFamily: 'helvetica', fontSize: 12 },
			),
		);
		const pdf = await firstPage(new Uint8Array(await renderPdf(renderer)));
		const firstY = pdf.items[0].transform[5];
		const row = pdf.items.filter((item) => item.transform[5] === firstY);
		expect(row.map((item) => item.str).join('')).toBe(firstLine);
		expect(
			Math.max(...row.map((item) => item.transform[4] + item.width)),
		).toBeLessThanOrEqual(24 + width);
		expect(pdf.links.length).toBeGreaterThan(1);
		expect(pdf.links.every((link) => link === 'https://example.com/')).toBe(
			true,
		);
	}
});

it('preserves justified German text lines and spacing across page fragments', async () => {
	const text =
		'Die Stadt plant neue Maßnahmen zur Klimawandelanpassung. Straßen und Plätze sollen auch an heißen Tagen nutzbar bleiben.\r\n\r\nSchluss.';
	async function render(height: number) {
		const renderer = new jspdf.Renderer({
			lang: 'de-DE',
			size: [250, height],
			marginTop: 20,
			marginBottom: 20,
		});
		const node = new Text(text, {
			width: (54 * 72) / 25.4 + 14,
			paddingLeft: 7,
			paddingRight: 7,
			textAlign: 'justify',
		});
		renderer.add(node);
		const snapshot = await extractPdfSnapshot(await renderPdf(renderer));
		const lines = snapshot.pages.flatMap(({ items }) => {
			const rows = new Map<number, typeof items>();
			for (const item of items) {
				if (!item.text.trim()) continue;
				const row = rows.get(item.y) ?? [];
				row.push(item);
				rows.set(item.y, row);
			}
			return [...rows.values()].map((row) => ({
				y: row[0].y,
				text: row.map((item) => item.text.trim()).join(' '),
				width: Math.max(...row.map((item) => item.x + item.width)) - row[0].x,
			}));
		});
		return { snapshot, lines };
	}
	const whole = await render(800);
	const split = await render(90);
	expect(whole.lines[0].text).toBe('Die Stadt plant neue Maß-');
	const [last, end] = whole.lines.slice(-2);
	expect([last.text, end.text]).toEqual(['nutzbar bleiben.', 'Schluss.']);
	expect(end.y - last.y).toBeCloseTo(
		2 * (whole.lines[1].y - whole.lines[0].y),
		1,
	);
	expect(split.snapshot.pages.length).toBeGreaterThan(1);
	expect(split.lines).toHaveLength(whole.lines.length);
	for (const [i, line] of split.lines.entries()) {
		expect(line.text).toBe(whole.lines[i].text);
		expect(line.width).toBeCloseTo(whole.lines[i].width, 1);
	}
	for (const line of whole.lines.slice(0, 4))
		expect(line.width).toBeCloseTo((54 * 72) / 25.4, 0);
	expect(whole.lines.at(-1)?.width).toBeLessThan(60);
});

it.each([
	['en-US', 'dictionary', ['dictio-', 'nary']],
	['en-GB', 'dictionary', ['diction-', 'ary']],
	['fr-FR', 'réorganisation', ['réorga-', 'nisation']],
	['und', 'dictionary', ['dictiona', 'ry']],
])(
	'selects hyphenation from document locale %s',
	async (lang, word, expected) => {
		const renderer = new jspdf.Renderer({ lang: lang as string });
		const node = new Text(word as string, {
			width: '15mm',
			textAlign: 'justify',
		});
		renderer.add(node);
		const pdf = await firstPage(new Uint8Array(await renderPdf(renderer)));
		expect(pdf.text).toEqual(expected);
	},
);

it('selects jsPDF dictionaries per node, inherits through lists and restores the document locale in cells', async () => {
	const british = { lang: 'en-Latn-GB', width: '15mm' } as const;
	const word = 'dictionary';
	const renderer = new JsPdfRenderer({ lang: 'en-US' }).add(
		new Text(word, { width: british.width }),
		new Text(word, british),
		new H2(word, { ...british, fontSize: 12, fontWeight: 'normal' }),
		new Paragraph(word, british),
		new Delta([{ insert: word }], { ...british, textAlign: 'justify' }),
		new OrderedList(['Start', new UnorderedList([word], { paddingLeft: 0 })], {
			width: 63,
			lang: 'en-GB',
		}),
		new Table([new Cell(word)], { gridTemplateColumns: [51] }),
		new Paragraph('Donaudampfschifffahrtsgesellschaft', {
			lang: 'de-AT',
			width: 78,
		}),
	);
	const { text } = await firstPage(new Uint8Array(await renderPdf(renderer)));
	expect(text).toEqual([
		'dictio-',
		'nary',
		'diction-',
		'ary',
		'diction-',
		'ary',
		'diction-',
		'ary',
		'diction-',
		'ary',
		'1. Start',
		'diction-',
		'ary',
		'dictio-',
		'nary',
		'Donaudampf-',
		'schifffahrtsge-',
		'sellschaft',
	]);
});

it('hyphenates left-aligned Typst content with regional language tags', async () => {
	const word = 'Donaudampfschifffahrtsgesellschaft';
	const settings = { width: 78, lang: 'de-DE' };
	const renderer = new Renderer({ lang: 'en-US' }).add(
		new Text(word, settings),
		new Paragraph(word, settings),
		new Delta([{ insert: word }], settings),
		new UnorderedList([word], { ...settings, width: 88 }),
	);
	const { items } = await firstPage(new Uint8Array(await renderPdf(renderer)));
	const parts = items.filter((i) => /[a-z]/i.test(i.str));
	expect(
		parts
			.map((i) => i.str)
			.join('')
			.replaceAll('-', ''),
	).toBe(word.repeat(4));
	expect(parts.every((i) => i.width <= 78)).toBe(true);
	const source = deltaToTypst([{ insert: word }], { lang: 'de-CH' });
	expect(source).toContain('lang: "de", region: "CH"');
	const raw = await firstPage(
		await renderTypst(`#block(width:78pt)[${source}]`),
	);
	expect(raw.text.length).toBeGreaterThan(1);
});

testEngines(
	'$name expands shorthand colors and applies opacity to text and rich runs',
	async ({ engine }) => {
		const renderer = new engine.Renderer().add(
			new Text('SHORT', { color: '#286' }),
			new Paragraph([{ text: 'LINK', href: 'https://example.com' }], {
				linkStyle: { color: '#286' },
			}),
			new Text('A', { color: '#ff000080' }),
			new Text('RGBA', { color: '#3698', border: '1pt solid #f003' }),
			new Paragraph([
				{ text: 'B', color: [255, 0, 0, 0.5] },
				{ text: 'C', color: '#abc' },
			]),
		);
		const {
			operations: { argsArray, fnArray },
		} = await firstPage(new Uint8Array(await renderPdf(renderer)));
		const fills = argsArray.flatMap((args, i) =>
			fnArray[i] === OPS.setFillRGBColor ? [args[0]] : [],
		);
		expect(fills.filter((color) => color === '#228866')).toHaveLength(2);
		expect(fills).toContain('#aabbcc');
		expect(fills).toContain('#336699');
		const opacity = (channel: 'ca' | 'CA') =>
			argsArray.flatMap((args, i) =>
				fnArray[i] === OPS.setGState
					? args[0]
							.filter(([key]: [string]) => key === channel)
							.map(([, value]: [string, number]) => value)
					: [],
			);
		const fillAlpha = opacity('ca');
		expect(fillAlpha.filter((a) => Math.abs(a - 0.5) < 0.01)).toHaveLength(2);
		expect(fillAlpha.some((a) => Math.abs(a - 8 / 15) < 0.005)).toBe(true);
		// jsPDF fills border bands, while Typst strokes their centerlines.
		expect(
			[...fillAlpha, ...opacity('CA')].some((a) => Math.abs(a - 0.2) < 0.005),
		).toBe(true);
		const invalid = await new engine.Renderer()
			.add(new Text('invalid', { color: '#12' }))
			.toUint8Array();
		expect(invalid.pdf).toBeNull();
		expect(invalid.diagnostics.errors[0].message).toContain('Invalid color');
	},
);

it.each(['jspdf', 'typst', 'typst-util'])(
	'ignores Quill font and size while retaining node styles in %s',
	async (backend) => {
		const fontFamily = backend === 'jspdf' ? 'courier' : 'DejaVu Sans';
		const fonts = [
			await readFile(new URL('./fixtures/DejaVuSans.ttf', import.meta.url)),
		];
		const ops: DeltaOperation[] = [
			{
				insert: 'Alpha ',
				attributes: { bold: true, font: 'Source Sans 3', size: 'huge' },
			},
			{
				insert: 'Beta ',
				attributes: { cursive: true, font: 'Source Sans 3', size: 9 },
			},
			{
				insert: 'Gamma',
				attributes: {
					underline: true,
					strike: true,
					color: '#136754',
					link: 'https://example.com',
					font: 'Source Sans 3',
					size: '28px',
				},
			},
			{ insert: '\n', attributes: { size: 'huge' } },
			{ insert: 'Heading' },
			{ insert: '\n', attributes: { header: 2, size: 'small' } },
		];
		const options = {
			fontFamily,
			fontSize: 17,
			headings: { 2: { fontSize: 19 } },
		};
		async function render(input: typeof ops) {
			let data: ArrayBuffer | Uint8Array;
			if (backend === 'typst-util') {
				const compile = await createTypstRenderer({ fonts });
				data = await compile(deltaToTypst(input, options));
			} else if (backend === 'typst') {
				const renderer = new typst.Renderer();
				await renderer.addFont(fonts[0]);
				renderer.add(new Delta(input, options));
				data = await renderPdf(renderer);
			} else {
				const renderer = new jspdf.Renderer();
				renderer.add(new Delta(input, options));
				data = await renderPdf(renderer);
			}
			return firstPage(new Uint8Array(data));
		}
		const clean = ops.map(({ insert, attributes }) => {
			const { font: _font, size: _size, ...styles } = attributes ?? {};
			return { insert, attributes: styles };
		});
		const actual = await render(ops);
		const expected = await render(clean);
		const normalized = (items: typeof actual.items) =>
			items.map((item) => ({
				...item,
				fontName: item.fontName.replace(/^g_d\d+_/, ''),
			}));
		expect(normalized(actual.items)).toEqual(normalized(expected.items));
		expect(actual.links).toEqual(['https://example.com/']);
		for (const item of actual.items.filter((item) => item.str.trim()))
			expect(item.height).toBeCloseTo(item.str === 'Heading' ? 19 : 17, 2);
	},
);

it.each([jspdf, typst])(
	'writes document metadata to the PDF (%#)',
	async (engine) => {
		const title = 'Monatsbericht "Übersicht"';
		const author = 'Jörg Example';
		const renderer = new engine.Renderer({ title, author, lang: 'de' });
		const task = getDocument({
			data: new Uint8Array(await renderPdf(renderer)),
		});
		try {
			const { info } = await (await task.promise).getMetadata();
			expect(info).toMatchObject({
				Title: title,
				Author: author,
				Language: 'de',
			});
		} finally {
			await task.destroy();
		}
	},
);

const ua = {
	pdfStandard: 'ua-1',
	title: 'Übersicht',
	lang: 'de-DE',
} as const;

it.each(['ua-1', undefined] as const)(
	'Typst only declares PDF/UA and displays the document title on opt-in (%s)',
	async (pdfStandard) => {
		const renderer = new Renderer({ ...ua, pdfStandard });
		renderer.add(new H1('Bericht'), new Text('Nord'));
		const task = getDocument({
			data: new Uint8Array(await renderPdf(renderer)),
		});
		try {
			const pdf = await task.promise;
			const { info, metadata } = await pdf.getMetadata();
			expect(info).toMatchObject({ Title: ua.title, Language: ua.lang });
			expect(metadata?.get('pdfuaid:part') ?? null).toBe(
				pdfStandard ? '1' : null,
			);
			expect(
				(await pdf.getViewerPreferences())?.get('DisplayDocTitle') ?? false,
			).toBe(!!pdfStandard);
		} finally {
			await task.destroy();
		}
	},
);

it.each([
	{ title: undefined },
	{ title: '  ' },
	{ lang: undefined },
	{ lang: '\t' },
])('PDF/UA requires explicit document metadata (%j)', async (missing) => {
	const renderer = new Renderer({ ...ua, ...missing });
	renderer.add(new H1('Heading'));
	expect(await renderer.toArrayBuffer()).toMatchObject({
		pdf: null,
		diagnostics: {
			errors: [
				{
					code: 'render-failed',
					message: expect.stringMatching(/PDF\/UA-1.*title.*language/),
				},
			],
		},
	});
});

it('PDF/UA keeps descriptions and excludes only explicitly decorative images from the tag tree', async () => {
	const renderer = new Renderer(ua);
	const source = new URL('../images/logo.png', import.meta.url).href;
	renderer.add(
		new H1('Bericht'),
		new Image(source, { width: 64, alt: 'Plan' }),
		new Delta([
			{ insert: { image: source }, attributes: { width: 64, alt: '' } },
		]),
	);
	const { structure, operations } = await firstPage(
		new Uint8Array(await renderPdf(renderer)),
	);
	expect(structure.children).toMatchObject([
		{
			role: 'Document',
			children: [{ role: 'H1' }, { role: 'Figure', alt: 'Plan' }],
		},
	]);
	expect(
		operations.fnArray.filter((op) => op === OPS.paintImageXObject),
	).toHaveLength(2);
});

it.each([false, true])(
	'preserves native Typst diagnostics once, including on failure (%s)',
	async (fail) => {
		class Probe extends typst.LayoutNode {
			protected async content() {
				return (
					'#text(font: "Imaginary Test Font")[ABC]' +
					(fail ? ' #let broken() = panic("test failure")\n#broken()' : '')
				);
			}
		}
		const renderer = new Renderer().add(
			new typst.CustomNode(() => new Probe({ height: 60 })),
		);
		const { pdf, diagnostics, metrics } = await renderer.toArrayBuffer();
		expect(diagnostics.warnings).toMatchObject([
			{
				code: 'typst-warning',
				message: expect.stringMatching(
					/unknown font family: imaginary test font/i,
				),
				source: {
					file: '/main.typ',
					line: expect.any(Number),
					column: expect.any(Number),
					endLine: expect.any(Number),
					endColumn: expect.any(Number),
				},
			},
		]);
		expect(metrics.typstCompilerMs).toBeGreaterThan(0);
		if (fail) {
			expect(pdf).toBeNull();
			expect(metrics.typstExportMs).toBe(0);
			expect(diagnostics.errors).toMatchObject([
				{
					code: 'typst-error',
					message: 'panicked with: test failure',
					trace: [
						{
							message: expect.stringContaining('broken'),
							source: { file: '/main.typ' },
						},
					],
				},
			]);
		} else {
			expect(pdf).not.toBeNull();
			expect(diagnostics.errors).toEqual([]);
			expect(metrics.typstCompilerCalls).toBeGreaterThan(1);
			expect(metrics.typstExportMs).toBeGreaterThan(0);
			expect(
				(metrics.typstCompilerMs ?? 0) + (metrics.typstExportMs ?? 0),
			).toBeLessThanOrEqual(metrics.durationMs);
		}
	},
);

it('PDF/UA reports accessibility errors without returning a fallback PDF', async () => {
	const source = new URL('../images/logo.png', import.meta.url).href;
	for (const [node, reason, code] of [
		[new Image(source, { width: 64 }), /missing alt text/i, 'typst-error'],
		[
			new Image(source, { width: 64, alt: '  ' }),
			/meaningful alt text/i,
			'render-failed',
		],
		[new H2('Skipped level'), /first heading/i, 'typst-error'],
	] as const) {
		const renderer = new Renderer(ua);
		renderer.add(node);
		const { pdf, diagnostics, metrics } = await renderer.toUint8Array();
		expect(pdf).toBeNull();
		expect(diagnostics.errors).toMatchObject([
			{ code, message: expect.stringMatching(reason) },
		]);
		if (node instanceof Image && node.settings.alt === undefined) {
			expect(diagnostics.errors[0].hints).toMatchObject([
				{ message: expect.stringContaining('alt text') },
			]);
			expect(metrics.typstExportMs).toBeGreaterThan(0);
		}
	}
});

it('rejects unsupported PDF standards and engines instead of ignoring the request', () => {
	expect(
		() =>
			new Renderer({ pdfStandard: 'ua-2' } as unknown as typst.RendererOptions),
	).toThrow(/ua-1/);
	expect(() => new JsPdfRenderer(ua)).toThrow(/Typst/);
});

it('jsPDF registers only the faces used for measurement, styled cells and headings', async () => {
	const renderer = new jspdf.Renderer();
	await renderer.measure(new Text('One'));
	expect(renderer.doc.getFontList()['Source Sans 3']).toEqual(['normal']);
	renderer.add(
		new Table([new Cell([{ text: 'Slanted', fontStyle: 'italic' }])], {
			gridTemplateColumns: [140],
		}),
		new Delta([
			{ insert: 'Title' },
			{ insert: '\n', attributes: { header: 1 } },
		]),
	);
	const page = await firstPage(new Uint8Array(await renderPdf(renderer)));
	expect(page.text).toEqual(['Slanted', 'Title']);
	expect(renderer.doc.getFontList()['Source Sans 3'].sort()).toEqual([
		'bold',
		'italic',
		'normal',
	]);
});

it('Typst loads the italic face only when a later footer needs it', async () => {
	const renderer = new typst.Renderer({
		wasmUrl: new URL('../typst/wasm/pkg/compiler_bg.wasm', import.meta.url),
	});
	const italic = vi.spyOn(typstFontFaces['latin-greek'], 'italic');
	try {
		const text = new Text('Body');
		await renderer.measure(text);
		renderer.add(text);
		await renderPdf(renderer);
		expect(italic).not.toHaveBeenCalled();
		renderer.setFooter(() => new Text('Footer', { fontStyle: 'italic' }), {
			height: 30,
		});
		const page = await firstPage(new Uint8Array(await renderPdf(renderer)));
		expect(italic).toHaveBeenCalledOnce();
		const body = page.items.find((item) => item.str === 'Body');
		const footer = page.items.find((item) => item.str === 'Footer');
		assert(body && footer);
		expect(footer.fontName).not.toBe(body.fontName);
	} finally {
		italic.mockRestore();
	}
});

testEngines('$name renders without bundled fonts', async ({ engine }) => {
	const renderer = new engine.Renderer({ fontPreset: 'none' });
	await renderer.addFont(
		new URL('./fixtures/DejaVuSans.ttf', import.meta.url).href,
	);
	await renderer.addFont(
		new URL('./fixtures/DejaVuSerif-Bold.ttf', import.meta.url).href,
	);
	const text = new Text('Report');
	expect((await renderer.measure(text)).height).toBeGreaterThan(0);
	renderer.add(
		text,
		new Paragraph([{ text: 'Bold', fontWeight: 'bold' }]),
		new OrderedList(['First', new UnorderedList(['Nested'])]),
		new Delta([{ insert: 'Delta' }]),
		new Table([new Cell('Cell')], { gridTemplateColumns: [120] }),
	);
	const { pdf, diagnostics } = await renderer.toUint8Array();
	expect(diagnostics).toEqual({ errors: [], warnings: [] });
	assert(pdf);
	expect((await firstPage(pdf)).text.join(' ')).toMatch(
		/Report.*Bold.*First.*Nested.*Delta.*Cell/,
	);
});

testEngines(
	'$name requires an unambiguous face only for text with fontPreset none',
	async ({ engine }) => {
		const options = { fontPreset: 'none' } as const;
		const images = new engine.Renderer(options);
		images.add(
			new Image(new URL('../images/logo.png', import.meta.url).href, {
				width: 64,
				height: 'auto',
			}),
		);
		await renderPdf(images);
		const empty = new engine.Renderer(options);
		await expect(empty.measure(new Text('No face'))).rejects.toThrow(/addFont/);
		empty.add(new Text('No face'));
		expect(await empty.toUint8Array()).toMatchObject({
			pdf: null,
			diagnostics: { errors: [{ code: 'missing-font-family' }] },
		});
		const supplied = Uint8Array.fromBase64(
			(await import('../fonts/normal.ts')).default,
		);
		const regular = new engine.Renderer(options);
		await regular.addFont(supplied, { fontFamily: 'Source Sans 3' });
		regular.add(new Text('Regular', { fontFamily: 'Source Sans 3' }));
		expect((await regular.toUint8Array()).diagnostics).toEqual({
			errors: [],
			warnings: [],
		});
		const missing = new engine.Renderer(options);
		await missing.addFont(supplied, { fontFamily: 'Source Sans 3' });
		missing.add(
			new Paragraph([{ text: 'Missing', fontWeight: 'bold' }], {
				fontFamily: 'Source Sans 3',
			}),
		);
		expect(await missing.toUint8Array()).toMatchObject({
			pdf: null,
			diagnostics: {
				errors: [
					{
						code: 'missing-font-family',
						message: expect.stringMatching(/bold/),
					},
				],
			},
		});
		const ambiguous = new engine.Renderer(options);
		await ambiguous.addFont(supplied);
		await ambiguous.addFont(
			new URL('./fixtures/DejaVuSans.ttf', import.meta.url).href,
			{ fontFamily: 'Brand' },
		);
		await ambiguous.measure(new Paragraph('OK', { fontFamily: 'Brand' }));
		ambiguous.add(
			new Table([new Cell('Ambiguous')], { gridTemplateColumns: [120] }),
		);
		expect(await ambiguous.toUint8Array()).toMatchObject({
			pdf: null,
			diagnostics: { errors: [{ code: 'ambiguous-font-family' }] },
		});
	},
);

it('jsPDF allows explicit standard fonts without a bundled fallback', async () => {
	const renderer = new jspdf.Renderer({ fontPreset: 'none' });
	renderer.add(
		new Text('Standard', { fontFamily: 'Helvetica' }),
		new Paragraph('Missing Ж', { fontFamily: 'helvetica' }),
	);
	const { pdf, diagnostics } = await renderer.toUint8Array();
	expect(diagnostics.warnings).toMatchObject([{ code: 'missing-glyph' }]);
	assert(pdf);
	expect(renderer.doc.getFontList()).not.toHaveProperty('Source Sans 3');
	const raw = Buffer.from(pdf).toString('latin1');
	expect(raw.match(/\/BaseFont \/\S+/g)).toEqual(['/BaseFont /Helvetica']);
	expect(raw).not.toContain('/FontFile');
});

it.each(['jsPDF', 'Typst'])(
	'renders only the selected bundled font coverage in %s',
	async (engine) => {
		const ops = [{ insert: 'München ✓\nПривет\nἙλλάς\n' }];
		for (const fontPreset of ['full', undefined, 'latin-cyrillic'] as const) {
			let data: ArrayBuffer;
			if (engine === 'jsPDF') {
				const renderer = new jspdf.Renderer({ fontPreset });
				renderer.add(new Delta(ops));
				data = await renderPdf(renderer);
			} else {
				const renderer = new typst.Renderer({ fontPreset });
				renderer.add(new Delta(ops));
				data = await renderPdf(renderer);
			}
			const { text } = await firstPage(new Uint8Array(data));
			const rendered = text.join(' ');
			expect(rendered).toContain('München ✓');
			expect(rendered.includes('Привет')).toBe(fontPreset !== undefined);
			expect(rendered.includes('Ἑλλάς')).toBe(fontPreset === 'full');
		}
	},
);

it('selects bundled Cyrillic coverage in handwritten Typst', async () => {
	const render = await createTypstRenderer({ fontPreset: 'latin-cyrillic' });
	const { text } = await firstPage(
		await render('#set text(font: "Source Sans 3", fallback: false)\nПривет'),
	);
	expect(text).toEqual(['Привет']);
});

it('keeps the ink of an uppercase umlaut inside a zero-margin Typst page', async () => {
	const fontSize = 16;
	const renderer = new Renderer();
	renderer.add(new Text('Ä', { fontSize, fontWeight: 'bold' }));
	const ops = [{ insert: 'Ä', attributes: { bold: true } }, { insert: '\n' }];
	const deltaRenderer = new Renderer();
	deltaRenderer.add(new Delta(ops, { fontSize }));
	const page = '#set page(paper: "a4", margin: 0pt)\n';
	const text = '#set text(font: "Source Sans 3", size: 16pt, weight: "bold")\n';
	const baseline = async (data: Uint8Array) => {
		const { items } = await firstPage(data);
		const umlaut = items.find((item) => item.str === 'Ä');
		if (!umlaut) throw new Error('Expected Ä in rendered PDF');
		return umlaut.transform[5];
	};
	// Glyph bounds put the top of the dots exactly at the page edge.
	const justFits = await baseline(
		await renderTypst(`${page}${text}#set text(top-edge: "bounds")\nÄ`),
	);
	const nativeDefault = await baseline(await renderTypst(`${page}${text}Ä`));
	expect(nativeDefault).toBeGreaterThan(justFits + 2);
	for (const data of [
		await renderPdf(renderer),
		await renderPdf(deltaRenderer),
		await renderTypst(page + deltaToTypst(ops, { fontSize })),
	]) {
		expect(await baseline(new Uint8Array(data))).toBeLessThan(justFits - 1);
	}
});

function alignmentFixture(engine: string, lineHeight?: number) {
	const Backend = engine === 'jsPDF' ? jspdf.Renderer : typst.Renderer;
	const renderer = new Backend({ lineHeight });
	let boxCount = 0;
	return {
		row(settings: TextSettings[], text = 'LABEL') {
			const cells = settings.map(
				(s): TextSettings => ({
					width: 90,
					fontSize: 14,
					paddingLeft: 8,
					paddingRight: 8,
					paddingTop: 4,
					paddingBottom: 12,
					backgroundColor: '#c6e4ff',
					...s,
				}),
			);
			const row: RowSettings = {
				width: 300,
				alignItems: 'start',
				marginBottom: 8,
			};
			renderer.add(new Row(row).add(...cells.map((s) => new Text(text, s))));
			boxCount += settings.length;
		},
		async boxes() {
			const {
				items,
				operations: { fnArray, argsArray },
			} = await firstPage(new Uint8Array(await renderPdf(renderer)));
			let matrix = [1, 0, 0, 1, 0, 0];
			const stack: number[][] = [];
			const boxes = fnArray
				.flatMap((op, i) => {
					const args = argsArray[i];
					if (op === OPS.save) stack.push(matrix);
					else if (op === OPS.restore) {
						const saved = stack.pop();
						assert(saved);
						matrix = saved;
					} else if (op === OPS.transform)
						matrix = Util.transform(matrix, args);
					else if (op === OPS.constructPath && args[0] === OPS.fill) {
						const bounds = [Infinity, Infinity, -Infinity, -Infinity];
						Util.axialAlignedBoundingBox(args[2], matrix, bounds);
						const [left, bottom, right, top] = bounds;
						const lines = items
							.filter(
								({ str, transform: [, , , , x, y] }) =>
									str.trim() &&
									x >= left &&
									x <= right &&
									y >= bottom &&
									y <= top,
							)
							.map(({ str, width, transform: [a, b, , , x, y] }) => ({
								str,
								width,
								x: x - left,
								y: top - y,
								a,
								b,
							}));
						return [{ width: right - left, height: top - bottom, lines }];
					}
					return [];
				})
				.slice(1); // Drop the page background.
			expect(boxes).toHaveLength(boxCount);
			return boxes;
		},
	};
}

const textAlignments = ['left', 'center', 'right'] as const;
const contentAlignments = ['start', 'center', 'end'] as const;

testEngines(
	'$name aligns stretched text within the full row height with and without links',
	async ({ engine }) => {
		const renderer = new engine.Renderer({ margin: 0 });
		for (const href of [undefined, 'https://example.org/']) {
			const labels = contentAlignments.map(
				(alignContent) =>
					new Text('A', { width: 60, minHeight: 30, alignContent, href }),
			);
			for (const size of [{ height: 100 }, { minHeight: 100 }, {}]) {
				const row = new Row(
					[...labels, new Node({ width: 40, height: 80 })],
					size,
				);
				renderer.add(new Page([row]));
			}
		}
		const { pages } = await extractPdfSnapshot(await renderPdf(renderer));
		expect(pages).toHaveLength(6);
		for (const [i, page] of pages.entries()) {
			const [start, middle, end] = page.items.filter((item) =>
				item.text.trim(),
			);
			const extra = (i % 3 === 2 ? 80 : 100) - 12 * 1.4;
			expect(start.y - middle.y).toBeCloseTo(extra / 2, 1);
			expect(start.y - end.y).toBeCloseTo(extra, 1);
		}
	},
);

testEngines(
	'$name aligns sideways text at its allocated height',
	async ({ engine }) => {
		for (const textAlign of textAlignments) {
			const renderer = new engine.Renderer({ size: [180, 120], margin: 10 });
			const label = (size: NodeSettings) =>
				new Text('Hi', {
					...size,
					writingMode: 'sideways-lr',
					width: 70,
					padding: [4, 8, 12, 6],
					textAlign,
				});
			renderer.add(
				new Page([label({ height: 100 })]),
				new Page([label({ minHeight: 100 })]),
				new Page([label({ flex: 1 })], { height: 100 }),
				label({ fillLastPage: true }),
			);
			const { pages } = await extractPdfSnapshot(await renderPdf(renderer));
			expect(pages).toHaveLength(4);
			for (const page of pages.slice(1))
				expect(page.items[0].y).toBeCloseTo(pages[0].items[0].y, 1);
		}
	},
);

it.each(['jsPDF', 'Typst'])(
	'%s aligns all nine combinations against the physical padding',
	async (engine) => {
		const pdf = alignmentFixture(engine);
		// Measure the native single-line box and baseline independently of box alignment.
		pdf.row([{}]);
		for (const writingMode of ['horizontal-tb', 'sideways-lr'] as const) {
			for (const alignContent of contentAlignments) {
				pdf.row(
					textAlignments.map((textAlign) => ({
						writingMode,
						alignContent,
						textAlign,
						height: 90,
					})),
				);
			}
		}
		const [natural, ...matrix] = await pdf.boxes();
		const lineHeight = natural.height - 4 - 12;
		const baseline = natural.lines[0].y - 4;
		// A 1.4em line removes 0.012em from each side of the 1.424em font box.
		expect(baseline).toBeCloseTo(14 * 1.012, 2);
		expect(lineHeight - baseline).toBeCloseTo(14 * 0.388, 2);
		for (const [i, box] of matrix.entries()) {
			const rotated = i >= 9;
			const along = (i % 3) / 2;
			const across = Math.floor((i % 9) / 3) / 2;
			expect(box.lines.map((line) => line.str)).toEqual(['LABEL']);
			const [{ a, b, x, y, width }] = box.lines;
			expect(rotated ? a : b).toBeCloseTo(0);
			expect(rotated ? b : a).toBeGreaterThan(0);
			const expectedX = rotated
				? 8 + baseline + across * (box.width - 16 - lineHeight)
				: 8 + along * (box.width - 16 - width);
			const expectedY = rotated
				? box.height - 12 - along * (box.height - 4 - 12 - width)
				: 4 + baseline + across * (box.height - 4 - 12 - lineHeight);
			// PDF.js glyph advances can differ slightly from the layout engine's font metrics.
			expect(Math.abs(x - expectedX), `cell ${i} X`).toBeLessThan(0.8);
			expect(Math.abs(y - expectedY), `cell ${i} Y`).toBeLessThan(0.8);
		}
	},
);

it.each(['jsPDF', 'Typst'])(
	'%s preserves alignment defaults and uses only available space',
	async (engine) => {
		const pdf = alignmentFixture(engine);
		const height = 90;
		pdf.row(
			[undefined, 'start' as const].map((alignContent) => ({
				height,
				alignContent,
			})),
		);
		pdf.row(
			[undefined, 'center' as const].map((alignContent) => ({
				height,
				writingMode: 'sideways-lr',
				alignContent,
			})),
		);
		pdf.row(contentAlignments.map((alignContent) => ({ alignContent })));
		pdf.row(
			contentAlignments.map((alignContent, i) => ({
				width: 'fit-content',
				writingMode: 'sideways-lr',
				textAlign: textAlignments[i],
				alignContent,
				height,
			})),
		);
		pdf.row(
			contentAlignments.map((alignContent) => ({
				minHeight: 62,
				alignContent,
			})),
		);
		pdf.row(
			contentAlignments.map((alignContent) => ({
				minHeight: 25,
				alignContent,
			})),
			'LONG\nSHORT',
		);
		for (const writingMode of ['horizontal-tb', 'sideways-lr'] as const) {
			pdf.row(
				contentAlignments.map((alignContent) => ({
					height,
					textAlign: 'center',
					writingMode,
					alignContent,
				})),
				'LONG\nSHORT',
			);
		}
		const boxes = await pdf.boxes();
		for (const start of [0, 2]) {
			const [implicit, explicit] = boxes.slice(start, start + 2);
			expect(implicit.lines[0].x).toBeCloseTo(explicit.lines[0].x, 1);
			expect(implicit.lines[0].y).toBeCloseTo(explicit.lines[0].y, 1);
		}
		const [naturalTop, naturalMiddle, naturalBottom] = boxes.slice(4, 7);
		for (const box of [naturalMiddle, naturalBottom])
			expect(box.lines[0].y).toBeCloseTo(naturalTop.lines[0].y, 1);
		for (const [i, box] of boxes.slice(7, 10).entries()) {
			// Both axes have 16 pt total padding, so rotation should preserve the natural thickness.
			expect(box.width).toBeCloseTo(naturalTop.height, 0);
			expect(box.height).toBeCloseTo(90, 0);
			expect(box.lines[0].x).toBeCloseTo(boxes[7].lines[0].x, 0);
			const [{ y, width }] = box.lines;
			expect(
				Math.abs(y - (box.height - 12 - (i * (box.height - 16 - width)) / 2)),
			).toBeLessThan(0.8);
		}
		for (const [i, box] of boxes.slice(10, 13).entries()) {
			expect(box.height).toBeCloseTo(62, 0);
			expect(box.lines[0].y - naturalTop.lines[0].y).toBeCloseTo(
				(i * (box.height - naturalTop.height)) / 2,
				1,
			);
		}
		const grown = boxes.slice(13, 16);
		for (const box of grown) {
			expect(box.height).toBeGreaterThan(25);
			expect(box.lines.map((line) => line.str)).toEqual(['LONG', 'SHORT']);
			for (const [i, line] of box.lines.entries())
				expect(line.y).toBeCloseTo(grown[0].lines[i].y, 1);
		}
		for (const start of [16, 19]) {
			const rotated = start === 19;
			const [top, middle, bottom] = boxes.slice(start, start + 3).map((box) => {
				expect(box.lines.map((line) => line.str)).toEqual(['LONG', 'SHORT']);
				return box.lines.map((line) => ({
					across: rotated ? line.x : line.y,
					along: rotated ? line.y : line.x,
				}));
			});
			for (const [i, line] of top.entries()) {
				const movement = bottom[i].across - line.across;
				expect(line.across).toBeGreaterThan(rotated ? 8 : 4);
				const across = rotated ? boxes[start].width : boxes[start].height;
				expect(movement).toBeCloseTo(across - grown[0].height, 0);
				expect(middle[i].across - line.across).toBeCloseTo(movement / 2, 1);
				expect(middle[i].along).toBeCloseTo(line.along, 1);
				expect(bottom[i].along).toBeCloseTo(line.along, 1);
			}
			if (rotated) {
				const { height, lines } = boxes[start];
				for (const { y, width } of lines)
					expect(Math.abs(y - width / 2 - (height + 4 - 12) / 2)).toBeLessThan(
						0.8,
					);
			}
			expect(middle[1].across - middle[0].across).toBeCloseTo(
				top[1].across - top[0].across,
				1,
			);
			expect(bottom[1].across - bottom[0].across).toBeCloseTo(
				top[1].across - top[0].across,
				1,
			);
		}
	},
);

it.each(['jsPDF', 'Typst'])(
	'%s aligns individual lines of a wrapped bottom-to-top paragraph',
	async (engine) => {
		const pdf = alignmentFixture(engine);
		pdf.row(
			textAlignments.map((textAlign) => ({
				textAlign,
				writingMode: 'sideways-lr',
				alignContent: 'center',
				fontSize: 11,
				height: 132,
			})),
			'Lorem ipsum dolor sit amet, consectetur adipiscing elit. Sed do eiusmod tempor.',
		);
		const boxes = await pdf.boxes();
		const [left] = boxes;
		expect(left.lines.map((line) => line.str.trim()).join(' ')).toBe(
			'Lorem ipsum dolor sit amet, consectetur adipiscing elit. Sed do eiusmod tempor.',
		);
		expect(left.lines).toHaveLength(4);
		for (const [column, box] of boxes.entries()) {
			expect(box.lines.map((line) => line.str)).toEqual(
				left.lines.map((line) => line.str),
			);
			for (const [i, { x, y, width }] of box.lines.entries()) {
				const anchor = y - (width * column) / 2;
				const expected = box.height - 12 - ((box.height - 4 - 12) * column) / 2;
				// PDF.js may include the wrap-boundary space in the extracted advance.
				expect(
					Math.abs(anchor - expected),
					`${textAlignments[column]} line ${i + 1}`,
				).toBeLessThan(2.8);
				expect(x).toBeCloseTo(left.lines[i].x, 1);
			}
		}
	},
);

testEngines(
	'$name keeps trimmed reference links inside their text boxes',
	async ({ engine }) => {
		const renderer = new engine.Renderer({
			margin: 0,
			fontSize: 20,
			lineHeight: 2,
			textBox: 'trim-both cap alphabetic',
		}).add(
			new Text(Ref.titleLink('#intro'), { width: 60 }),
			new Text(['P ', Ref.pageLink('#intro')]),
			new Text('NEXT'),
			new PageBreak(),
			new H1('FIRST LAST', { id: 'intro' }),
		);
		const { items, annotations } = await firstPage(
			new Uint8Array(await renderPdf(renderer)),
		);
		const baseline = (word: string) => {
			const item = items.find((item) => item.str.trim() === word);
			assert(item);
			return item.transform[5];
		};
		expect(baseline('FIRST') - baseline('LAST')).toBeCloseTo(40);
		expect(baseline('LAST') - baseline('NEXT')).toBeCloseTo(26.4);
		const links = annotations
			.map(({ rect }) => rect)
			.sort((a, b) => b[3] - a[3]);
		expect(links).toHaveLength(3);
		expect(links[0][3]).toBeCloseTo(baseline('FIRST') + 13.2);
		expect(links[0][1]).toBeGreaterThanOrEqual(links[1][3] - 0.01);
		expect(links[1][1]).toBeCloseTo(baseline('LAST'));
		expect(links[2][3]).toBeCloseTo(baseline('LAST'));
		expect(links[2][1]).toBeCloseTo(baseline('NEXT') + 13.2);
	},
);

testEngines(
	'$name falls back to the typographic ascender for missing cap and x heights',
	async ({ engine }) => {
		const renderer = new engine.Renderer({ fontPreset: 'none', fontSize: 20 });
		await renderer.addFont(
			new URL('./fixtures/DejaVuSans.ttf', import.meta.url).href,
		);
		for (const textBox of [
			'cap alphabetic',
			'ex alphabetic',
			'text alphabetic',
		] as const) {
			const { height } = await renderer.measure(new Text('Hx', { textBox }));
			// DejaVu Sans has an OS/2 ascender of 1556 and 2048 units per em.
			expect(height).toBeCloseTo((20 * 1556) / 2048);
		}
	},
);

it('Typst links a trimmed title as one box only when the full reference fits', async () => {
	const reference = [
		'See ',
		Ref.titleLink('#intro'),
		' ',
		Ref.pageLink('#intro'),
	];
	const renderer = new Renderer({
		fontSize: 20,
		lineHeight: 2,
		textBox: 'cap alphabetic',
	}).add(
		new Text(reference, { width: 200 }),
		// The title alone fits in 110 pt, but the prefix pushes LAST to line two.
		new Text(reference, { width: 110 }),
		new PageBreak(),
		new H1('FIRST LAST', { id: 'intro' }),
	);
	const { annotations, items } = await firstPage(
		new Uint8Array(await renderPdf(renderer)),
	);
	const links = annotations
		.map(({ rect }) => rect)
		.sort((a, b) => b[3] - a[3] || a[0] - b[0]);
	expect(links).toHaveLength(5);
	for (const rect of links) expect(rect[3] - rect[1]).toBeCloseTo(13.2);
	const prefixes = items.filter((item) => item.str.trim() === 'See');
	expect(links[0][0]).toBeGreaterThan(
		prefixes[0].transform[4] + prefixes[0].width - 0.01,
	);
	expect(links[0][1]).toBeCloseTo(links[1][1]);
	expect(links[2][1]).toBeCloseTo(prefixes[1].transform[5]);
	expect(links[2][1] - links[3][1]).toBeCloseTo(40);
	expect(links[3][1]).toBeCloseTo(links[4][1]);
});

it.each(['jsPDF', 'Typst'])(
	'%s trims textBox edges without changing wrapped baseline spacing',
	async (engine) => {
		const pdf = alignmentFixture(engine);
		pdf.row([
			{ textBox: 'trim-both cap alphabetic' },
			{ textBox: 'trim-both ex text' },
			{ textBox: 'trim-both text alphabetic' },
		]);
		pdf.row(
			[1.2, 2].map((lineHeight) => ({
				width: 58,
				fontSize: 10,
				lineHeight,
				textBox: 'trim-both cap alphabetic',
			})),
			'FIRST SECOND',
		);
		pdf.row(
			[
				{ textBoxTrim: 'trim-start', textBoxEdge: 'cap alphabetic' },
				{ textBox: 'trim-both cap alphabetic', textBoxTrim: 'trim-end' },
				{ textBoxEdge: 'cap alphabetic' },
			],
			'FIRST\nSECOND',
		);
		const [cap, ex, baseline, tight, loose, start, end, normal] =
			await pdf.boxes();
		for (const [box, top, bottom] of [
			[start, 0.66, 0.388],
			[end, 1.012, 0],
			[normal, 1.012, 0.388],
		] as const) {
			expect(box.lines[0].y - 4).toBeCloseTo(14 * top, 2);
			expect(box.lines[1].y - box.lines[0].y).toBeCloseTo(19.6, 2);
			expect(box.height - 12 - box.lines[1].y).toBeCloseTo(14 * bottom, 2);
		}
		// The variable and static Source Sans faces differ by one font unit at x-height.
		for (const [box, top, bottom] of [
			[cap, 0.66, 0],
			[ex, 0.486, 0.4],
			[baseline, 1.024, 0],
		] as const) {
			expect(Math.abs(box.lines[0].y - 4 - 14 * top)).toBeLessThan(0.015);
			expect(box.height - 12 - box.lines[0].y).toBeCloseTo(14 * bottom, 2);
		}
		for (const [box, advance] of [
			[tight, 12],
			[loose, 20],
		] as const) {
			expect(box.lines[1].y - box.lines[0].y).toBeCloseTo(advance, 2);
			expect(box.height - 16).toBeCloseTo(6.6 + advance, 2);
		}
	},
);

it.each(['jsPDF', 'Typst'])(
	'%s splits positive and negative leading evenly across wrapped lines',
	async (engine) => {
		for (const [factor, expected] of [
			[1, 10],
			[1.3, 13],
			[1.6, 16],
		]) {
			const pdf = alignmentFixture(engine, factor);
			const text = 'FIRST SECOND';
			pdf.row(
				[
					{ width: 58, fontSize: 10 },
					{ width: 58, fontSize: 10, textBox: 'trim-both text' },
				],
				text,
			);
			pdf.row(
				[
					{
						writingMode: 'sideways-lr',
						textAlign: 'center',
						fontSize: 10,
						height: 58,
					},
				],
				text,
			);
			const [horizontal, trimmed, rotated] = await pdf.boxes();
			for (const box of [horizontal, trimmed, rotated])
				expect(box.lines.map((line) => line.str.trim())).toEqual([
					'FIRST',
					'SECOND',
				]);
			expect(horizontal.lines[1].y - horizontal.lines[0].y).toBeCloseTo(
				expected,
				2,
			);
			expect(rotated.lines[1].x - rotated.lines[0].x).toBeCloseTo(expected, 2);
			expect(horizontal.height - 16).toBeCloseTo(2 * expected, 2);
			expect(horizontal.lines[0].y - 4).toBeCloseTo(expected / 2 + 3.12, 2);
			expect(trimmed.height - 16).toBeCloseTo(14.24 + expected, 2);
			expect(trimmed.lines[0].y - 4).toBeCloseTo(10.24, 2);
			expect(trimmed.lines[1].y - trimmed.lines[0].y).toBeCloseTo(expected, 2);
		}
	},
);

it.each([1.3, 1.6])(
	'uses the requested spacing for wrapped Typst Delta text at factor %s',
	async (factor) => {
		const renderer = new Renderer();
		renderer.add(
			new Delta([{ insert: 'FIRST SECOND\n' }], {
				width: 58,
				fontSize: 10,
				lineHeight: factor,
			}),
		);
		const { items } = await firstPage(
			new Uint8Array(await renderPdf(renderer)),
		);
		const lines = items.filter((item) => item.str.trim());
		expect(lines.map((item) => item.str.trim())).toEqual(['FIRST', 'SECOND']);
		expect(lines[0].transform[5] - lines[1].transform[5]).toBeCloseTo(
			10 * factor,
			2,
		);
	},
);

it('jsPDF justifies rotated wrapped lines to the padded height except the last', async () => {
	const pdf = alignmentFixture('jsPDF');
	const text =
		'Lorem ipsum dolor sit amet, consectetur adipiscing elit. Sed do eiusmod tempor.';
	pdf.row(
		(['left', 'justify'] as const).map((textAlign) => ({
			textAlign,
			writingMode: 'sideways-lr',
			fontSize: 11,
			height: 132,
		})),
		text,
	);
	const [left, justified] = await pdf.boxes();
	expect(left.lines).toHaveLength(4);
	for (const [i, control] of left.lines.entries()) {
		// PDF.js may extract widely spaced words as separate items on the same baseline.
		const line = justified.lines.filter(
			(item) => Math.abs(item.x - control.x) < 0.1,
		);
		expect(
			line
				.map((item) => item.str.trim())
				.join(' ')
				.replace(/\s+/g, ' '),
		).toBe(control.str.trim());
		const start = Math.max(...line.map((item) => item.y));
		const end = Math.min(...line.map((item) => item.y - item.width));
		expect(start).toBeCloseTo(justified.height - 12, 0);
		if (i < left.lines.length - 1) {
			expect(end).toBeCloseTo(4, 0);
			expect(control.y - control.width - end).toBeGreaterThan(5);
		} else {
			expect(end).toBeCloseTo(control.y - control.width, 1);
		}
	}
});

it('shares Typst warmup without adding content to the first document', async () => {
	const ready = typst.init();
	expect(typst.init()).toBe(ready);
	await ready;
	expect(typst.init()).toBe(ready);
	const renderer = new Renderer();
	renderer.add(new Text('Report'));
	const { pdf, metrics } = await renderer.toUint8Array();
	assert(pdf);
	expect((await firstPage(pdf)).text).toEqual(['Report']);
	expect(metrics.typstCompilerCalls).toBe(1);
});

it('compiles handwritten Typst and resolves virtual includes per export', async () => {
	const source = '#include "sections/intro.typ"';
	const [first, second] = await Promise.all([
		renderTypst(source, { files: { 'sections/intro.typ': 'Erster Bericht' } }),
		renderTypst(source, { files: { 'sections/intro.typ': 'Zweiter Bericht' } }),
	]);
	expect((await firstPage(first)).text).toEqual(['Erster Bericht']);
	expect((await firstPage(second)).text).toEqual(['Zweiter Bericht']);
	await expect(renderTypst('#unrecognized-function()')).rejects.toThrow(
		/\/main\.typ:.*unknown variable(?:: unrecognized-function| `unrecognized-function`)/,
	);
});

it('keeps native autolinking in handwritten Typst', async () => {
	const url = 'https://example.org/raw';
	expect((await firstPage(await renderTypst(url))).links).toEqual([url]);
});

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
	'$name preserves indentation and keeps nonbreaking spaces together',
	async ({ engine }) => {
		const renderer = new engine.Renderer({ margin: 10 }).add(
			new Paragraph('\tAAA'),
			new Delta([{ insert: '    AAA\nxxx AA\u00a0BB' }], { width: 40 }),
		);
		const { items } = await firstPage(
			new Uint8Array(await renderPdf(renderer)),
		);
		const lines = items.filter((item) => item.str.trim());
		expect(lines[0].transform[4]).toBeGreaterThan(19);
		expect(lines[1].transform[4]).toBeCloseTo(lines[0].transform[4], 2);
		expect(lines[2].str.trim()).toBe('xxx');
		expect(lines[3].transform[4]).toBeCloseTo(10, 2);
		expect(lines[3].transform[5]).toBe(lines.at(-1)?.transform[5]);
	},
);

testEngines(
	'$name allows single lines on either side of a paragraph page break',
	async ({ engine }) => {
		for (const before of [0, 63]) {
			const renderer = new engine.Renderer({ size: [105, 103], margin: 10 });
			if (before) renderer.add(new Node({ height: before }));
			renderer.add(
				new Paragraph(
					'Alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu',
				),
			);
			const { pages } = await extractPdfSnapshot(await renderPdf(renderer));
			expect(
				pages.map(
					({ items }) =>
						new Set(
							items.filter((item) => item.text.trim()).map((item) => item.y),
						).size,
				),
			).toEqual(before ? [1, 4] : [4, 1]);
		}
	},
);

it.each(['jspdf', 'typst', 'typst-util'])(
	'aligns capped Delta images and their links inside asymmetric margins in %s',
	async (backend) => {
		const png = await readFile(new URL('../images/fold.png', import.meta.url));
		const link = 'https://example.org/';
		const ops = [
			{
				insert: { image: `data:image/png;base64,${png.toString('base64')}` },
				attributes: { width: 40, height: 20, link },
			},
		];
		for (const textAlign of ['center', 'right'] as const) {
			const options = {
				textAlign,
				image: { margin: [4, 8, 2, 12] as const, maxWidth: 30, maxHeight: 8 },
			};
			const Engine = backend === 'jspdf' ? JsPdfRenderer : Renderer;
			const data =
				backend === 'typst-util'
					? await renderTypst(
							`#set page(width:180pt, height:190pt, margin:10pt)\n${deltaToTypst(ops, { ...options, imagePath: () => 'fold.png' })}`,
							{ files: { 'fold.png': png } },
						)
					: new Uint8Array(
							await renderPdf(
								new Engine({ size: [180, 190], margin: 10 }).add(
									new Delta(ops, options),
								),
							),
						);
			const { annotations } = await firstPage(data);
			const x = textAlign === 'center' ? 84 : 146;
			expect(annotations).toMatchObject([
				{ url: link, rect: [x, 168, x + 16, 176] },
			]);
		}
	},
);

it('compiles converted Delta with literal text, formatted runs, lists, links, and caller-provided images', async () => {
	const literal = '"\\" #panic("not code")';
	const source = deltaToTypst(
		{
			ops: [
				{ insert: 'Monatsübersicht' },
				{ insert: '\n', attributes: { header: 2 } },
				{ insert: `${literal} ` },
				{
					insert: 'Quelle',
					attributes: {
						bold: true,
						italic: true,
						underline: true,
						color: '#286',
						link: 'https://example.org/k',
					},
				},
				{ insert: '\nErstens' },
				{ insert: '\n', attributes: { list: 'ordered' } },
				{ insert: 'Unterpunkt\n', attributes: { list: 'bullet', indent: 1 } },
				{ insert: 'Zweitens\n', attributes: { list: 'ordered' } },
				{
					insert: { image: 'https://example.org/unused.png' },
					attributes: { width: '35px' },
				},
				{ insert: '\nDanach\n', attributes: { link: '/relative' } },
			],
		},
		{ lang: 'de', textAlign: 'justify', imagePath: () => 'logo.png' },
	);
	const data = await renderTypst(source, {
		files: {
			'logo.png': await readFile(
				new URL('../images/logo.png', import.meta.url),
			),
		},
	});
	const { text, links, operations } = await firstPage(data);
	expect(text).toEqual([
		'Monatsübersicht',
		literal,
		'Quelle',
		'1.',
		'Erstens',
		'•',
		'Unterpunkt',
		'2.',
		'Zweitens',
		'Danach',
	]);
	expect(links).toEqual(['https://example.org/k']);
	expect(operations.fnArray).toContain(OPS.paintImageXObject);
	expect(
		operations.argsArray.some(
			(args, index) =>
				operations.fnArray[index] === OPS.setFillRGBColor &&
				args[0] === '#228866',
		),
	).toBe(true);
});

it('writes optional image alt text to the tagged PDF without a visible caption', async () => {
	const renderer = new Renderer();
	const source = new URL('../images/logo.png', import.meta.url).href;
	const alt = 'Geländekarte "Nord" – Maßstab \\ 1:1000';
	renderer.add(new Image(source, { width: 64, height: 'auto', alt }));
	renderer.add(new Image(source, { width: 64, height: 'auto' }));
	const { structure, text } = await firstPage(
		new Uint8Array(await renderPdf(renderer)),
	);
	const document = structure.children[0];
	expect(document).toMatchObject({
		role: 'Document',
		children: [{ role: 'Figure', alt: alt }, { role: 'Figure' }],
	});
	if ('children' in document)
		expect(document.children[1]).not.toHaveProperty('alt');
	expect(text).toEqual([]);
});

it.each(['typst', 'typst-util'])(
	'preserves Quill image alt text in %s',
	async (backend) => {
		const source = new URL('../images/logo.png', import.meta.url);
		const alt = 'Karte "Nord" – Maßstab \\ 1:1000';
		const ops = [
			{ insert: { image: source.href }, attributes: { width: 64, alt } },
			{ insert: { image: source.href }, attributes: { width: 64 } },
		];
		let data: Uint8Array;
		if (backend === 'typst') {
			const renderer = new Renderer();
			renderer.add(new Delta(ops));
			data = new Uint8Array(await renderPdf(renderer));
		} else {
			data = await renderTypst(
				deltaToTypst(ops, { imagePath: () => 'logo.png' }),
				{ files: { 'logo.png': await readFile(source) } },
			);
		}
		const { structure, text } = await firstPage(data);
		const document = structure.children[0];
		expect(document).toMatchObject({
			role: 'Document',
			children: [{ role: 'Figure', alt }, { role: 'Figure' }],
		});
		if ('children' in document)
			expect(document.children[1]).not.toHaveProperty('alt');
		expect(text).toEqual([]);
	},
);

it('flows a node-built German report across pages and numbers an explicit landscape page', async () => {
	const renderer = new Renderer({
		lang: 'de',
		marginLeft: 36,
		marginBottom: 18,
	});
	const header = new Row({ width: 490, paddingTop: 12 }).add(
		new Text('Berichtskopf'),
		new Image(new URL('../images/logo.png', import.meta.url).href, {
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

function testEngines(
	title: string,
	run: (entry: { name: string; engine: PdfTestEngine }) => Promise<void>,
) {
	it(title.replace('$name', 'jsPDF'), () =>
		run({ name: 'jsPDF', engine: jspdf }),
	);
	it(title.replace('$name', 'Typst'), () =>
		run({ name: 'Typst', engine: typst }),
	);
}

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
	'$name respects column gaps when distributing or wrapping a row',
	async ({ engine }) => {
		for (const [width, justifyContent, flexWrap, expectedOffset] of [
			[130, 'space-between', 'nowrap', 84],
			[130, 'start', 'nowrap', 60],
			[106, 'space-between', 'wrap', 60],
			[105, 'space-between', 'wrap', 0],
		] as const) {
			const renderer = new engine.Renderer();
			const row = new Row({
				width,
				justifyContent,
				flexWrap,
				columnGap: 22,
			});
			row.add(new Text('LEFT', { width: 38 }));
			row.add(new Text('RIGHT', { width: 46 }));
			renderer.add(row);
			const { items } = await firstPage(
				new Uint8Array(await renderPdf(renderer)),
			);
			const labels = items.filter(({ str }) => str.trim());
			expect(labels.map(({ str }) => str.trim())).toEqual(['LEFT', 'RIGHT']);
			const [left, right] = labels;
			expect(right.transform[4] - left.transform[4]).toBeCloseTo(
				expectedOffset,
				1,
			);
			if (expectedOffset === 0)
				expect(right.transform[5]).toBeLessThan(left.transform[5]);
			else expect(right.transform[5]).toBeCloseTo(left.transform[5], 1);
		}
	},
);

testEngines(
	'$name fits linked Delta images inside their margins and independent caps',
	async ({ engine }) => {
		const renderer = new engine.Renderer({ margin: '30pt 40pt' });
		const source = new URL('../images/logo.png', import.meta.url).pathname;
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
	'$name aligns the sections and keeps decoration margins outside the nodes',
	async ({ engine }) => {
		async function render(margin?: number) {
			const renderer = new engine.Renderer({ marginLeft: 47, marginRight: 29 });
			const width = renderer.contentWidth;
			renderer.setHeader(new Text('HEADER', { width }), {
				marginBottom: margin,
			});
			renderer.setFooter(new Text('FOOTER', { width }), {
				marginTop: margin,
			});
			renderer.add(new Text('LEFT', { width }));
			renderer.add(new Text('RIGHT', { width, textAlign: 'right' }));
			const { pages } = await extractPdfSnapshot(await renderPdf(renderer));
			expect(pages).toHaveLength(1);
			return {
				...pages[0],
				items: pages[0].items.filter(({ text }) => text.trim()),
			};
		}
		const page = await render();
		const noGap = await render(0);
		const [header, left, right, footer] = page.items;
		expect(page.items.map(({ text }) => text)).toEqual([
			'HEADER',
			'LEFT',
			'RIGHT',
			'FOOTER',
		]);
		for (const item of [header, left, footer])
			expect(item.x).toBeCloseTo(47, 0);
		expect(page.width - right.x - right.width).toBeCloseTo(29, 0);
		expect(header.y).toBe(noGap.items[0].y);
		expect(footer.y).toBe(noGap.items[3].y);
		expect(noGap.items[1].y - left.y).toBeCloseTo(12, 0);
	},
);

testEngines(
	'$name applies renderer margin before side overrides',
	async ({ engine }) => {
		const renderer = new engine.Renderer({
			size: [300, 400],
			margin: '1pc',
			marginLeft: 0,
			marginBottom: 21,
		});
		expect(renderer.contentWidth).toBe(288);
		expect(renderer.totalPageMargins).toBe(33);
		renderer.add(
			new Node({
				width: 90,
				height: 25,
				backgroundColor: '#ff0000',
			}),
		);
		const { operations } = await firstPage(
			new Uint8Array(await renderPdf(renderer)),
		);
		const box = pdfFills(operations).find(({ color }) => color === '#ff0000');
		expect(box?.bounds.map(Math.round)).toEqual([0, 363, 90, 388]);
	},
);

testEngines(
	'$name uses the same four faces for text, headings and rich text',
	async ({ engine }) => {
		const renderer = new engine.Renderer({
			headings: { 1: { fontStyle: 'italic' } },
		});
		for (const fontStyle of ['normal', 'italic'] as const) {
			for (const fontWeight of ['normal', 'bold'] as const) {
				const label = `${fontStyle}-${fontWeight}`;
				renderer.add(new Text(label, { fontWeight, fontStyle }));
				renderer.add(
					new Paragraph([{ text: `rich-${label}`, fontWeight, fontStyle }]),
				);
			}
		}
		renderer.add(new Text('Title', { headingLevel: 1 }));
		renderer.add(
			new Delta([
				{ insert: 'Delta' },
				{ insert: '\n', attributes: { header: 1 } },
			]),
		);
		const { items } = await firstPage(
			new Uint8Array(await renderPdf(renderer)),
		);
		const fonts = new Map(
			items.map((item) => [item.str.trim(), item.fontName]),
		);
		const labels = [
			'normal-normal',
			'normal-bold',
			'italic-normal',
			'italic-bold',
		];
		expect(new Set(labels.map((label) => fonts.get(label))).size).toBe(4);
		for (const label of labels) {
			expect(fonts.has(label)).toBe(true);
			expect(fonts.get(`rich-${label}`)).toBe(fonts.get(label));
		}
		for (const label of ['Title', 'Delta'])
			expect(fonts.get(label)).toBe(fonts.get('italic-bold'));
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

function pdfStrokes({
	fnArray,
	argsArray,
}: Awaited<ReturnType<typeof firstPage>>['operations']) {
	let state = { matrix: [1, 0, 0, 1, 0, 0], thickness: 1, color: '' };
	const stack: (typeof state)[] = [];
	return fnArray.flatMap((op, i) => {
		const args = argsArray[i];
		if (op === OPS.save) stack.push({ ...state });
		else if (op === OPS.restore) state = stack.pop() ?? state;
		else if (op === OPS.transform)
			state.matrix = Util.transform(state.matrix, args);
		else if (op === OPS.setLineWidth) state.thickness = args[0];
		else if (op === OPS.setStrokeRGBColor) state.color = args[0];
		else if (op === OPS.constructPath && args[0] === OPS.stroke) {
			const bounds = [Infinity, Infinity, -Infinity, -Infinity];
			Util.axialAlignedBoundingBox(args[2], state.matrix, bounds);
			return [{ ...state, bounds, top: bounds[3] + state.thickness / 2 }];
		}
		return [];
	});
}

function pdfFills({
	fnArray,
	argsArray,
}: Awaited<ReturnType<typeof firstPage>>['operations']) {
	let state = { matrix: [1, 0, 0, 1, 0, 0], color: '#000000' };
	const stack: (typeof state)[] = [];
	return fnArray.flatMap((op, i) => {
		const args = argsArray[i];
		if (op === OPS.save) stack.push({ ...state });
		else if (op === OPS.restore) state = stack.pop() ?? state;
		else if (op === OPS.transform)
			state.matrix = Util.transform(state.matrix, args);
		else if (op === OPS.setFillRGBColor) state.color = args[0];
		else if (op === OPS.constructPath && args[0] === OPS.fill) {
			const bounds = [Infinity, Infinity, -Infinity, -Infinity];
			Util.axialAlignedBoundingBox(args[2], state.matrix, bounds);
			return [{ color: state.color, bounds }];
		}
		return [];
	});
}

it('restricts node settings to declared keys in both engines', () => {
	expectTypeOf<string>().not.toExtend<keyof NodeSettings>();
	expectTypeOf<string>().not.toExtend<TextSettings['fontWeight']>();
	expectTypeOf<jspdf.Renderer['toArrayBuffer']>().toEqualTypeOf<
		typst.Renderer['toArrayBuffer']
	>();
	expectTypeOf<jspdf.Renderer['addFont']>().toEqualTypeOf<
		typst.Renderer['addFont']
	>();
});

it('converts absolute lengths without creating a renderer', () => {
	expect(points('25.4mm')).toBeCloseTo(72);
	expect(points('96px')).toBe(72);
	expect(points('25.4 mm')).toBeNaN();
	expect(points('96\tpx')).toBeNaN();
	expect(points(['4pt'] as never)).toBeNaN();
});

it('rejects variable fonts in jsPDF before registering any face', async () => {
	const renderer = new JsPdfRenderer();
	const variable = (await import('../fonts/variable.ts')).default;
	const bytes = Uint8Array.fromBase64(variable);
	const padded = new Uint8Array(bytes.length + 7);
	padded.set(bytes, 7);
	await expect(renderer.addFont(padded.subarray(7))).rejects.toThrow(
		/jsPDF.*variable fonts.*static/i,
	);
	await expect(
		renderer.addFont(`data:font/ttf;base64,${variable}`, {
			fontFamily: 'Report',
		}),
	).rejects.toThrow(/variable fonts/i);
	expect(renderer.doc.getFontList()).not.toHaveProperty('Report');
});

it('accepts variable fonts in Typst only without face overrides', async () => {
	const renderer = new typst.Renderer();
	const name = 'Source Sans 3';
	const bytes = Uint8Array.fromBase64(
		(await import('../fonts/variable-italic.ts')).default,
	);
	for (const options of [
		{ fontWeight: 'normal' },
		{ fontStyle: 'italic' },
	] as const) {
		// @ts-expect-error JavaScript callers get a runtime error too.
		await expect(renderer.addFont(bytes, options)).rejects.toThrow(
			/fontWeight and fontStyle on the text/i,
		);
	}
	await renderer.addFont(bytes, { fontFamily: 'Report' });
	expect(
		renderer.fontFamily('Report', { fontStyle: 'italic', fontWeight: 'bold' }),
	).toBe(name);
	renderer.add(
		new Text('Variable', {
			fontFamily: 'Report',
			fontStyle: 'italic',
		}),
	);
	expect(
		(await firstPage(new Uint8Array(await renderPdf(renderer)))).text,
	).toEqual(['Variable']);
});

it('Typst prioritizes a supplied Source Sans 3 face via addFont', async () => {
	// Only the supplied regular font covers Ж. The bundled variable font also covers M.
	const bytes = Uint8Array.fromBase64(
		(await import('../fonts/normal-latin-cyrillic.ts')).default,
	);
	const renderer = new typst.Renderer();
	await renderer.addFont(bytes);
	const options = { fontFamily: 'Source Sans 3' };
	renderer.add(new Text('MЖ', options));
	renderer.add(
		new Paragraph([{ text: 'MЖ' }, { text: 'M', fontWeight: 'bold' }], options),
	);
	for (let i = 0; i < 2; i++) {
		const { pdf, diagnostics } = await renderer.toArrayBuffer();
		assert(pdf);
		expect(diagnostics.warnings).toEqual([
			{
				code: 'fallback-font-overridden',
				message: expect.stringMatching(/Source Sans 3.*normal/),
			},
		]);
		const { items } = await firstPage(new Uint8Array(pdf));
		const glyphs = items.flatMap((item) =>
			Array.from(item.str, (char) => ({ char, font: item.fontName })),
		);
		expect(glyphs.map((g) => g.char).join('')).toBe('MЖMЖM');
		for (const glyph of glyphs.slice(0, 4))
			expect(glyph.font).toBe(glyphs[1].font);
		expect(glyphs[4].font).not.toBe(glyphs[1].font);
	}
});

testEngines(
	'$name gives an explicit Source Sans 3 alias priority only for the registered face',
	async ({ engine }) => {
		const renderer = new engine.Renderer({ fontSize: 20, lineHeight: 2 });
		const options = { fontFamily: 'Source Sans 3' };
		await renderer.addFont(
			new URL('./fixtures/DejaVuSans.ttf', import.meta.url).href,
			options,
		);
		renderer.add(new Text('M\nM', options));
		renderer.add(new Text('M\nM', { ...options, fontWeight: 'bold' }));
		const { pdf, diagnostics } = await renderer.toArrayBuffer();
		assert(pdf);
		expect(diagnostics.warnings.map((w) => w.code)).toEqual([
			'fallback-font-overridden',
		]);
		const { items } = await firstPage(new Uint8Array(pdf));
		const words = items.filter((item) => item.str === 'M');
		expect(words).toHaveLength(4);
		expect(words[0].width).toBeCloseTo(17.26, 1);
		expect(words[2].width).toBeCloseTo(15.24, 1);
		for (const i of [0, 2])
			expect(words[i].transform[5] - words[i + 1].transform[5]).toBeCloseTo(
				40,
				2,
			);
	},
);

it('registers separate font faces from bytes and an explicit URL', async () => {
	const renderer = new JsPdfRenderer();
	const regular = (await import('../fonts/normal.ts')).default;
	const bold = (await import('../fonts/bold.ts')).default;
	await renderer.addFont(Uint8Array.fromBase64(regular), {
		fontFamily: 'Report',
	});
	await renderer.addFont(`data:font/ttf;base64,${bold}`, {
		fontFamily: 'Report',
	});
	expect(renderer.doc.getFontList().Report).toEqual(['normal', 'bold']);
	renderer.add(
		new Text('Custom face', {
			fontFamily: 'Report',
			fontWeight: 'bold',
		}),
	);
	const snapshot = await extractPdfSnapshot(await renderPdf(renderer));
	expect(snapshot.pages[0].items[0].text).toBe('Custom face');
});

testEngines(
	'$name selects four different families in one RichText without fontFamily',
	async ({ engine, name }) => {
		const faces = [
			['CaveatBrush-Regular', 'Caveat Brush'],
			['DejaVuSansMono-Oblique', 'DejaVu Sans Mono'],
			['DejaVuSerif-Bold', 'DejaVu Serif'],
			['DejaVuSans-BoldOblique', 'DejaVu Sans'],
		] as const;
		const runs = [
			{ text: 'Normal ' },
			{ text: 'Italic ', fontStyle: 'italic' },
			{ text: 'Bold ', fontWeight: 'bold' },
			{ text: 'Bold Italic', fontWeight: 'bold', fontStyle: 'italic' },
		] satisfies RichText;
		const files = faces.map(
			([file]) => new URL(`./fixtures/${file}.ttf`, import.meta.url).href,
		);
		const renderer = new engine.Renderer({ fontSize: 24 });
		// Register out of order so insertion order cannot stand in for face matching.
		for (const index of [2, 0, 3, 1]) await renderer.addFont(files[index]);
		renderer.add(new Paragraph(runs));
		const task = getDocument({
			data: new Uint8Array(await renderPdf(renderer)),
			fontExtraProperties: true,
		});
		try {
			const page = await (await task.promise).getPage(1);
			await page.getOperatorList();
			const { items } = await page.getTextContent();
			const words = items
				.filter((item) => 'str' in item)
				.filter((item) => item.str.trim());
			expect(words.map((item) => item.str.trim())).toEqual(
				runs.map((run) => run.text.trim()),
			);
			for (const [i, word] of words.entries()) {
				const font = page.commonObjs.get(word.fontName).name;
				// Typst embeds a subset prefix and PostScript name; jsPDF uses the family.
				expect(font.replace(/^[A-Z]{6}\+/, '')).toBe(
					faces[i][name === 'Typst' ? 0 : 1],
				);
				const single = new engine.Renderer({ fontSize: 24 });
				await single.addFont(files[i]);
				single.add(new Text(runs[i].text.trim(), runs[i]));
				const reference = await firstPage(
					new Uint8Array(await renderPdf(single)),
				);
				expect(word.width).toBeCloseTo(reference.items[0].width, 3);
			}
		} finally {
			await task.destroy();
		}
	},
);

testEngines(
	'$name warns once per ambiguous face and still renders the bundled default',
	async ({ engine }) => {
		const renderer = new engine.Renderer({ fontSize: 20 });
		await renderer.addFont(
			new URL('./fixtures/CaveatBrush-Regular.ttf', import.meta.url).href,
		);
		await renderer.addFont(
			await readFile(new URL('./fixtures/DejaVuSans.ttf', import.meta.url)),
			{ fontFamily: 'Brand' },
		);
		renderer.add(new Text('M'));
		renderer.add(new Paragraph('M'));
		renderer.add(new Text('M', { fontFamily: 'Brand' }));
		renderer.add(new Delta([{ insert: 'M' }], { fontFamily: 'Brand' }));
		const { pdf, diagnostics } = await renderer.toArrayBuffer();
		expect(diagnostics.errors).toEqual([]);
		expect(diagnostics.warnings).toEqual([
			{
				code: 'ambiguous-font-family',
				message: expect.stringMatching(
					/normal.*normal.*Caveat Brush.*Brand.*Source Sans 3.*fontFamily/,
				),
			},
		]);
		assert(pdf);
		const { items } = await firstPage(new Uint8Array(pdf));
		const glyphs = items.filter((item) => item.str.trim());
		expect(glyphs[0].width).toBeLessThan(16);
		expect(glyphs[1].fontName).toBe(glyphs[0].fontName);
		expect(glyphs[2].width).toBeCloseTo(17.26, 1);
		expect(glyphs[3].fontName).toBe(glyphs[2].fontName);
	},
);

testEngines(
	'$name selects Source Sans 3 explicitly without warning about unused ambiguous faces',
	async ({ engine }) => {
		const reference = new engine.Renderer();
		reference.add(new Text('Measure'));
		const expected = await firstPage(
			new Uint8Array(await renderPdf(reference)),
		);
		const renderer = new engine.Renderer();
		for (const file of ['DejaVuSans', 'CaveatBrush-Regular']) {
			await renderer.addFont(
				new URL(`./fixtures/${file}.ttf`, import.meta.url).href,
			);
		}
		const options = { fontFamily: 'Source Sans 3' };
		renderer.add(new Text('Measure', options));
		renderer.add(new Paragraph('Measure', options));
		const { pdf, diagnostics } = await renderer.toArrayBuffer();
		expect(diagnostics).toEqual({ errors: [], warnings: [] });
		assert(pdf);
		const { items } = await firstPage(new Uint8Array(pdf));
		const words = items.filter((item) => item.str === 'Measure');
		expect(words).toHaveLength(2);
		for (const word of words)
			expect(word.width).toBeCloseTo(expected.items[0].width, 3);
	},
);

testEngines(
	'$name rejects missing explicit families before rendering and identifies the affected nodes',
	async ({ engine }) => {
		const renderer = new engine.Renderer();
		await renderer.addFont(
			new URL('./fixtures/DejaVuSans.ttf', import.meta.url).href,
		);
		renderer.add(new Text('Measure', { fontFamily: 'Absent' }));
		renderer.add(new Paragraph('Measure', { fontFamily: 'Typo' }));
		renderer.add(
			new Delta([{ insert: 'Measure' }], {
				fallbackFont: 'Missing fallback',
			}),
		);
		renderer.add(new Text('Measure', { fontFamily: 'Source Sans 3' }));
		renderer.add(new Text('Measure', { fontFamily: 'DejaVu Sans' }));
		const { pdf, diagnostics } = await renderer.toArrayBuffer();
		expect(pdf).toBeNull();
		expect(diagnostics.warnings).toEqual([]);
		expect(diagnostics.errors).toEqual(
			['Absent', 'Typo', 'Missing fallback'].map((family, i) => ({
				code: 'missing-font-family',
				path: `body[${i}]`,
				message: expect.stringContaining(family),
			})),
		);
	},
);

it('directs JavaScript callers to addFont for the Typst node renderer', () => {
	// @ts-expect-error Legacy constructor option.
	expect(() => new typst.Renderer({ fonts: [] })).toThrow('addFont');
});

it('recognizes an embedded Typst family before the first render', async () => {
	const renderer = new typst.Renderer();
	await renderer.addFont(
		new URL('./fixtures/DejaVuSans.ttf', import.meta.url).href,
	);
	const text = new Text('Measure', { fontFamily: 'dejavu sans' });
	const before = await renderer.measure(text);
	renderer.add(text);
	renderer.add(new Text('Measure'));
	const { pdf, diagnostics } = await renderer.toArrayBuffer();
	assert(pdf);
	expect(diagnostics.warnings).toEqual([]);
	const { items } = await firstPage(new Uint8Array(pdf));
	const words = items.filter((item) => item.str === 'Measure');
	expect(words[0].fontName).toBe(words[1].fontName);
	expect(await renderer.measure(text)).toEqual(before);
});

testEngines(
	'$name keeps measurement warnings out of completed and ongoing renders',
	async ({ engine }) => {
		const renderer = new engine.Renderer();
		for (const file of ['DejaVuSans', 'CaveatBrush-Regular']) {
			await renderer.addFont(
				new URL(`./fixtures/${file}.ttf`, import.meta.url).href,
			);
		}
		const probe = new Column([
			new Text('Ambiguous'),
			new Paragraph('Ambiguous'),
			new Table([new Cell('Ambiguous')], { gridTemplateColumns: [90] }),
			new Column(),
		]);
		renderer.add(new Text('Explicit', { fontFamily: 'Source Sans 3' }));
		const first = await renderer.toArrayBuffer();
		assert(first.pdf);
		await renderer.measure(probe);
		expect(first.diagnostics.warnings).toEqual([]);
		renderer.addPage(async () => {
			await renderer.measure(probe);
			return new Text('Explicit', { fontFamily: 'Source Sans 3' });
		});
		const next = await renderer.toArrayBuffer();
		assert(next.pdf);
		expect(next.diagnostics.warnings).toEqual([]);
		const rendered = await renderer.add(probe).toArrayBuffer();
		assert(rendered.pdf);
		expect(rendered.diagnostics.warnings.map(({ code }) => code)).toContain(
			'ambiguous-font-family',
		);
	},
);

it('accepts built-in jsPDF fonts without a missing family error', async () => {
	const renderer = new JsPdfRenderer();
	renderer.add(new Text('Hello', { fontFamily: 'Helvetica' }));
	const { pdf, diagnostics } = await renderer.toArrayBuffer();
	assert(pdf);
	expect(diagnostics.warnings).toEqual([]);
});

it('configures jsPDF to draw directly in PDF points', () => {
	expect(new JsPdfRenderer().doc.internal.scaleFactor).toBe(1);
});

testEngines(
	'$name exposes mixed page and node lengths in points and preserves them in the PDF',
	async ({ engine }) => {
		const renderer = new engine.Renderer({
			size: ['4in', '12.7cm'],
			margin: ['2pc', '24px', 0, '12.7mm'],
			marginBottom: 12,
		});
		expect(renderer.pageWidth).toBeCloseTo(288, 5);
		expect(renderer.pageHeight).toBeCloseTo(360, 5);
		expect(renderer.contentWidth).toBeCloseTo(234, 5);
		expect(renderer.totalPageMargins).toBeCloseTo(36, 5);
		const mixed = new Text('Mixed', {
			width: '50.8mm',
			height: '96px',
			paddingLeft: '1pc',
			fontSize: '16px',
		});
		renderer.add(mixed);
		renderer.add(
			new Text('Points', {
				width: 144,
				height: 72,
				paddingLeft: 12,
				fontSize: 12,
			}),
		);
		const { pages } = await extractPdfSnapshot(await renderPdf(renderer));
		const measured = await renderer.measure(mixed);
		expect(measured.width).toBeCloseTo(144, 5);
		expect(measured.totalHeight).toBeCloseTo(72, 5);
		expect(pages).toHaveLength(1);
		expect(pages[0]).toMatchObject({ width: 288, height: 360 });
		const labels = pages[0].items.filter(({ text }) => text.trim());
		expect(labels).toMatchObject([
			{ text: 'Mixed', x: 48, height: 12 },
			{ text: 'Points', x: 48, height: 12 },
		]);
		expect(labels[0].y - labels[1].y).toBeCloseTo(72, 1);
	},
);

async function flexBoxes(engine: PdfTestEngine, node: Node) {
	const renderer = new engine.Renderer({ margin: 0, size: [400, 500] });
	renderer.add(node);
	const { operations } = await firstPage(
		new Uint8Array(await renderPdf(renderer)),
	);
	return pdfFills(operations)
		.filter((box) => box.color === '#ff0000')
		.map(({ bounds: [x, y, right, top] }) =>
			[x, 500 - top, right - x, top - y].map(Math.round),
		)
		.sort((a, b) => a[1] - b[1] || a[0] - b[0]);
}

testEngines(
	'$name shares automatic widths after percentage bases, caps and gaps',
	async ({ engine }) => {
		const box = { height: 20, backgroundColor: '#ff0000' } as const;
		const row = new Row(
			[
				new Node({ ...box, width: '25%' }),
				new Column({ ...box, flexBasis: '10%' }),
				new Node({ ...box, maxWidth: '15%' }),
				new Row({ ...box, width: 'auto' }),
			],
			{ padding: 20, gap: 10 },
		);
		expect(await flexBoxes(engine, new Column([row]))).toEqual([
			[20, 20, 90, 20],
			[120, 20, 36, 20],
			[166, 20, 54, 20],
			[230, 20, 150, 20],
		]);
		expect(
			await flexBoxes(
				engine,
				new Column(
					[new Node({ flexBasis: '25%', backgroundColor: '#ff0000' })],
					{ height: 220, padding: 10 },
				),
			),
		).toEqual([[10, 10, 380, 50]]);
	},
);

testEngines(
	'$name measures relative and intrinsic widths per placement',
	async ({ engine }) => {
		const renderer = new engine.Renderer({ margin: 0, size: 400 });
		const node = new Column({ width: '75%', maxWidth: '60%', height: 10 });
		const image = new Image(
			new URL('../images/logo.png', import.meta.url).href,
			{ width: '40%', height: 'auto' },
		);
		expect((await renderer.measure(image, { width: 250 })).width).toBeCloseTo(
			100,
		);
		const badge = new Row([new Node({ flexBasis: 35, height: 5 })], {
			width: 'fit-content',
			padding: 4,
		});
		expect((await renderer.measure(badge)).width).toBeCloseTo(43);
		for (const width of [200, 300])
			expect((await renderer.measure(node, { width })).width).toBeCloseTo(
				width * 0.6,
			);
		const text = new Text('Label');
		const label = await renderer.measure(text);
		const group = new Row(
			[
				new Column([text], { width: 'fit-content', padding: 4 }),
				new Node({ width: 30, height: 10 }),
			],
			{ width: 'fit-content', gap: 7, padding: 5 },
		);
		expect((await renderer.measure(group)).width).toBeCloseTo(
			label.width + 55,
			1,
		);
		expect(
			(
				await renderer.measure(
					new Row(
						[
							new Node({ width: 80, height: 10 }),
							new Node({ width: 60, height: 10 }),
						],
						{ width: 'fit-content', flexWrap: 'wrap', gap: 5 },
					),
					{ width: 120 },
				)
			).width,
		).toBeCloseTo(80);
		const result = await renderer
			.add(new Node({ width: '-10%', height: 5 }))
			.toArrayBuffer();
		expect(result.diagnostics.errors.length).toBeGreaterThan(0);
	},
);

it('keeps nested Typst columns side by side when only the longer text spans pages', async () => {
	const renderer = new Renderer({ size: [260, 160], margin: 10 });
	for (const count of [4, 60]) {
		if (count > 4) renderer.add(new PageBreak());
		renderer.add(
			new Column([
				new Text('Overview'),
				new Row(
					[
						new Column([new Text('Left'), new Text('word '.repeat(count))], {
							width: 100,
							padding: 5,
						}),
						new Column([new Text('Right')], { width: 120, padding: 8 }),
					],
					{ gap: 20, alignItems: 'start' },
				),
			]),
		);
	}
	const { pages } = await extractPdfSnapshot(await renderPdf(renderer));
	expect(pages.length).toBeGreaterThan(2);
	for (const page of pages.slice(0, 2)) {
		expect(page.items.find((item) => item.text === 'Left')?.x).toBe(15);
		expect(page.items.find((item) => item.text === 'Right')?.x).toBe(138);
	}
	expect(
		pages
			.flatMap((page) => page.items)
			.map((item) => item.text)
			.join(' ')
			.match(/word/g),
	).toHaveLength(64);
});

it('keeps wrapped Typst cards in reading order and drops the gap at page breaks', async () => {
	const renderer = new Renderer({ size: [240, 100], margin: 10 });
	const cards = Array.from(
		{ length: 8 },
		(_, i) =>
			new Column([new Text(`Card ${i}`)], {
				width: i % 2 ? 120 : 90,
				padding: 6,
			}),
	);
	renderer.add(
		new Row(cards, { width: 220, columnGap: 10, rowGap: 13, flexWrap: 'wrap' }),
	);
	const { pages } = await extractPdfSnapshot(await renderPdf(renderer));
	expect(pages).toHaveLength(2);
	const rows = pages.map((page) =>
		page.items.filter((item) => item.text.trim()),
	);
	expect(rows.flat().map((item) => item.text)).toEqual(
		cards.map((_, i) => `Card ${i}`),
	);
	for (const items of rows) {
		expect(items.map((item) => item.x)).toEqual([16, 116, 16, 116]);
		expect(items[0].y).toEqual(rows[0][0].y);
		expect(Math.abs(items[2].y - items[0].y)).toBeCloseTo(41.8, 1);
	}
});

it('uses the tallest sibling to align or split a wrapped Typst line after plain cards', async () => {
	for (const before of [0, 72]) {
		const renderer = new Renderer({ size: [240, 150], margin: 10 });
		if (before) renderer.add(new Node({ height: before }));
		renderer.add(
			new Row(
				[
					new Column([new Text('Left')], { width: 100 }),
					new Column([new Text('Right')], { width: 100 }),
					new Column([new Text('A\nB\nC\nD')], { width: 100 }),
					new Text('End', { alignContent: 'end', width: 100 }),
				],
				{ width: 220, gap: 10, flexWrap: 'wrap' },
			),
		);
		const { pages } = await extractPdfSnapshot(await renderPdf(renderer));
		const rows = pages.map((page) =>
			page.items.filter((item) => item.text.trim()),
		);
		expect(
			rows.map((items) => items.map((item) => item.text).join(' ')),
		).toEqual(
			before ? ['Left Right A End', 'B C D'] : ['Left Right A B C D End'],
		);
		expect(rows[0].at(-1)?.y).toBe(rows[0].at(-2)?.y);
	}
});

it('starts a stretched Typst column in the remaining page space', async () => {
	for (const count of [5, 18]) {
		const renderer = new Renderer({ size: [220, 200], margin: 10 });
		const lines = Array.from({ length: count }, (_, i) => `Reading ${i}`);
		renderer.add(new Node({ height: 120 }));
		renderer.add(
			new Row(
				[
					new Column([new Text(lines.join('\n'), { width: 140, flex: 1 })], {
						flex: 1,
					}),
				],
				{ width: 200 },
			),
		);
		const { pages } = await extractPdfSnapshot(await renderPdf(renderer));
		const readings = pages.map((page) =>
			page.items.map((item) => item.text).filter(Boolean),
		);
		expect(readings.flat()).toEqual(lines);
		expect(readings[0]).toEqual(lines.slice(0, 3));
	}
});

it('includes gaps and padding in Typst flex column overflow checks', async () => {
	for (const height of [48, 49]) {
		const renderer = new Renderer();
		renderer.add(
			new Column(
				[
					new Row([new Text('Station')], { flex: 1, alignItems: 'center' }),
					new Text('Reviewed', { flex: 2 }),
				],
				{ height, padding: 5, gap: 5 },
			),
		);
		const { diagnostics } = await renderer.toArrayBuffer();
		// Two 12 pt lines at 1.4 plus 15 pt of spacing need 48.6 pt.
		expect(diagnostics.errors.map((error) => error.code)).toEqual(
			height === 48 ? ['vertical-overflow'] : [],
		);
	}
});

testEngines(
	'$name keeps every line visible when flex content spans pages',
	async ({ engine }) => {
		const lines = Array.from({ length: 40 }, (_, i) => `line-${i + 1}`);
		for (const mode of ['grow', 'auto', 'center', 'minimum']) {
			const renderer = new engine.Renderer({ size: [220, 250], margin: 10 });
			const column = new Column(
				[
					new Text(lines.join('\n'), {
						width: 140,
						borderTopLeftRadius: 10,
						backgroundColor: '#ffeecc',
						border: '1pt solid #000000',
						flex: mode === 'grow' || mode === 'minimum' ? 1 : undefined,
					}),
					new Text('FOOT', { marginTop: mode === 'auto' ? 'auto' : 0 }),
				],
				mode === 'minimum'
					? { width: 180, minHeight: 60 }
					: {
							flex: 1,
							justifyContent: mode === 'center' ? 'center' : 'start',
						},
			);
			renderer.add(
				mode === 'minimum'
					? column
					: new Row([column, new Node({ width: 20, height: 20 })], {
							width: 180,
						}),
			);
			const { pages } = await extractPdfSnapshot(await renderPdf(renderer));
			const items = pages
				.flatMap((p) => p.items)
				.filter((item) => item.text.trim());
			expect(
				items.map((item) => item.text),
				mode,
			).toEqual([...lines, 'FOOT']);
			expect(
				items.every((item) => item.y >= 10 && item.y <= 240),
				mode,
			).toBe(true);
		}
	},
);

testEngines(
	'$name measures a nested row before sharing surplus height',
	async ({ engine }) => {
		const box = { width: 20, height: 20, backgroundColor: '#ff0000' } as const;
		const row = new Row([new Node({ ...box, height: 88 })], {
			flex: 1,
			alignItems: 'center',
		});
		expect(
			await flexBoxes(
				engine,
				new Column([row, new Node({ ...box, flex: 1 })], { height: 140 }),
			),
		).toEqual([
			[0, 8, 20, 88],
			[0, 104, 20, 36],
		]);
		for (const child of [
			new Row([new Node(box)], { width: 60, alignItems: 'center' }),
			new Column([new Node(box)], {
				width: 60,
				minHeight: 100,
				justifyContent: 'center',
			}),
		]) {
			const siblingHeight = child instanceof Row ? 120 : 50;
			expect(
				await flexBoxes(
					engine,
					new Row([child, new Node({ width: 20, height: siblingHeight })], {
						width: 100,
					}),
				),
			).toEqual([[0, child instanceof Row ? 50 : 40, 20, 20]]);
		}
	},
);

testEngines(
	'$name distributes minimum height after reserving a column basis',
	async ({ engine }) => {
		const box = { width: 20, height: 20, backgroundColor: '#ff0000' } as const;
		for (const auto of [false, true]) {
			const column = new Column(
				[
					new Node({ ...box, flexBasis: 60 }),
					new Node({ ...box, marginTop: auto ? 'auto' : 0 }),
				],
				{
					minHeight: 110,
					gap: 10,
					justifyContent: auto ? 'start' : 'space-between',
				},
			);
			expect(await flexBoxes(engine, column)).toEqual([
				[0, 0, 20, 60],
				[0, 90, 20, 20],
			]);
		}
	},
);

testEngines(
	'$name allows a zero-width spacer but rejects collapsed flex text',
	async ({ engine }) => {
		const fixed = new Node({
			width: 180,
			height: 20,
			backgroundColor: '#ff0000',
		});
		const spacer = new Node({ flex: 1 });
		expect(
			await flexBoxes(engine, new Row([fixed, spacer], { width: 180 })),
		).toEqual([[0, 0, 180, 20]]);
		const text = new Text('VISIBLE', { flex: 1 });
		for (const nodes of [
			[fixed, text],
			[text, fixed],
		]) {
			const renderer = new engine.Renderer();
			renderer.add(new Row(nodes, { width: 180 }));
			const { pdf, diagnostics } = await renderer.toArrayBuffer();
			expect(pdf).toBeNull();
			expect(diagnostics.errors[0].code).toBe('horizontal-overflow');
		}
	},
);

testEngines(
	'$name positions contained artwork against the final flex box',
	async ({ engine }) => {
		const renderer = new engine.Renderer({ size: [200, 300], margin: 10 });
		// The 1216 × 192 wordmark fits a 152 pt track at exactly 24 pt high.
		const image = new Image('images/logo.png', {
			flex: 1,
			width: 152,
			height: 24,
			objectPosition: 'bottom',
		});
		renderer.add(
			new Row([image, new Node({ width: 28, height: 80 })], { width: 180 }),
		);
		renderer.add(new Column([image], { width: 152, height: 100 }));
		const {
			operations: { fnArray, argsArray },
		} = await firstPage(new Uint8Array(await renderPdf(renderer)));
		const images = fnArray.flatMap((op, i) =>
			op === OPS.transform && argsArray[i][0] > 1
				? [argsArray[i].map(Math.round)]
				: [],
		);
		expect(images).toEqual([
			[152, 0, 0, 24, 10, 210],
			[152, 0, 0, 24, 10, 110],
		]);
	},
);

it('Typst keeps repeated nested labels flush unless the column specifies a gap', async () => {
	const renderer = new Renderer({ fontSize: 10, margin: 0 });
	for (const gap of [0, 0, 0, 7]) {
		renderer.add(
			new Row(
				[
					new Column([new Text('North'), new Text('South')], {
						flex: 1,
						padding: 3,
						gap,
					}),
				],
				{ width: 120, alignItems: 'start' },
			),
		);
	}
	const { items, text } = await firstPage(
		new Uint8Array(await renderPdf(renderer)),
	);
	expect(text).toEqual(Array(4).fill(['North', 'South']).flat());
	const labels = items.filter((item) => item.str.trim());
	for (const [i, distance] of [14, 20, 14, 20, 14, 20, 21].entries()) {
		expect(labels[i].transform[5] - labels[i + 1].transform[5]).toBeCloseTo(
			distance,
			2,
		);
	}
});

testEngines(
	'$name reserves intrinsic label widths before growing a sibling',
	async ({ engine }) => {
		const label = new Text('WWW iii');
		const renderer = new engine.Renderer();
		const { width } = await renderer.measure(label);
		const row = new Row(
			[
				label,
				new Node({ flex: 1, height: 25, backgroundColor: '#ff0000' }),
				label,
			],
			{ width: 300, gap: 12 },
		);
		const [[x, , w]] = await flexBoxes(engine, row);
		expect(Math.abs(x - width - 12)).toBeLessThan(1);
		expect(Math.abs(w - (276 - 2 * width))).toBeLessThan(1);
	},
);

it('keeps Typst intrinsic rows on the same baselines when a link requires the full cell height', async () => {
	const text =
		'Alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu';
	async function positions(href?: string) {
		const renderer = new Renderer({ size: [240, 280], margin: 10 });
		renderer.add(
			new Node({ height: 240 }),
			new Row([new Text('Label'), new Text(text, { flex: 1, href })], {
				gap: 10,
			}),
		);
		const { pages } = await extractPdfSnapshot(await renderPdf(renderer));
		return pages.map(({ items }) =>
			items
				.filter((item) => item.text.trim())
				.map(({ text, x, y }) => ({ text, x, y })),
		);
	}
	const plain = await positions();
	expect(plain).toHaveLength(2);
	expect(plain[0][0].text).toBe('Label');
	expect(
		plain
			.flat()
			.slice(1)
			.map((item) => item.text.trim())
			.join(' '),
	).toBe(text);
	expect(await positions('https://example.org/')).toEqual(plain);
});

it('matches Typst paragraph widths for shaped labels before a flexible sibling', async () => {
	const renderer = new Renderer({ margin: 0 });
	for (const [label, settings] of [
		['AV office ffi', { fontWeight: 'bold', fontStyle: 'italic' }],
		['13.5 m', { fontStyle: 'italic' }],
		['Überblick', { fontWeight: 'bold' }],
	] as const) {
		for (const fontFamily of [undefined, 'Source Sans 3']) {
			renderer.add(
				new Row(
					[
						new Text(label, { ...settings, fontFamily, fontSize: 15 }),
						new Text('Marker', { flex: 1 }),
					],
					{ gap: 7 },
				),
			);
		}
	}
	const { pages } = await extractPdfSnapshot(await renderPdf(renderer));
	const markers = pages[0].items.filter((item) => item.text === 'Marker');
	expect(markers).toHaveLength(6);
	for (const i of [0, 2, 4])
		expect(markers[i].x).toBeCloseTo(markers[i + 1].x, 2);
});

testEngines(
	'$name aligns child boxes without moving text inside them',
	async ({ engine }) => {
		const renderer = new engine.Renderer({ margin: 0 });
		const child = new Text('Child', { height: 30, width: 80 });
		renderer.add(
			new Page([child]),
			new Page([child], { minHeight: 110, justifyContent: 'end' }),
			new Page([
				new Column([child], { minHeight: 110, justifyContent: 'center' }),
			]),
			new Page([new Row([child], { minHeight: 110, alignItems: 'end' })]),
		);
		const { pages } = await extractPdfSnapshot(await renderPdf(renderer));
		const [start, end, center, row] = pages.map((page) => page.items[0].y);
		expect(start - end).toBeCloseTo(80, 1);
		expect(start - center).toBeCloseTo(40, 1);
		expect(start - row).toBeCloseTo(80, 1);
	},
);

testEngines(
	'$name honors minimum heights when centering on either axis',
	async ({ engine }) => {
		const child = new Node({
			height: 20,
			width: 50,
			backgroundColor: '#ff0000',
		});
		const settings = {
			width: 150,
			minHeight: 80,
			alignItems: 'center',
			justifyContent: 'center',
		} as const;
		for (const node of [
			new Row([child], settings),
			new Column([child], settings),
		]) {
			expect(await flexBoxes(engine, node)).toEqual([[50, 30, 50, 20]]);
		}
	},
);

testEngines(
	'$name rejects invalid growth factors and overflowing bases',
	async ({ engine }) => {
		for (const [settings, code] of [
			[{ flexGrow: -1 }, 'invalid-geometry'],
			[{ flexBasis: 140 }, 'horizontal-overflow'],
		] as const) {
			const renderer = new engine.Renderer();
			renderer.add(
				new Row([new Node({ ...settings, height: 10 })], { width: 100 }),
			);
			const { pdf, diagnostics } = await renderer.toUint8Array();
			expect(pdf).toBeNull();
			expect(diagnostics.errors[0].code).toBe(code);
		}
	},
);

testEngines(
	'$name resolves bases, weights, caps and gaps per wrapped line',
	async ({ engine }) => {
		const box = (settings: NodeSettings) =>
			new Node({ backgroundColor: '#ff0000', height: 20, ...settings });
		const row = new Row(
			[
				box({ width: 40 }),
				box({ flexBasis: '1in', flexGrow: 1 }),
				box({ flex: 2, flexBasis: 48 }),
				box({ flex: 1, flexBasis: 160, maxWidth: 170 }),
				box({ flex: 1, flexBasis: 60 }),
			],
			{ width: 300, padding: 10, gap: 10, flexWrap: 'wrap' },
		);
		expect(await flexBoxes(engine, row)).toEqual([
			[10, 10, 40, 20],
			[60, 10, 105, 20],
			[175, 10, 115, 20],
			[10, 40, 170, 20],
			[190, 40, 100, 20],
		]);
	},
);

testEngines(
	'$name positions children on both axes inside padded boxes',
	async ({ engine }) => {
		const box = { width: 30, height: 20, backgroundColor: '#ff0000' } as const;
		const row = new Row(
			[new Node(box), new Node({ ...box, alignSelf: 'end' })],
			{
				width: 200,
				height: 100,
				gap: 10,
				padding: 10,
				justifyContent: 'center',
				alignItems: 'center',
			},
		);
		expect(await flexBoxes(engine, row)).toEqual([
			[65, 40, 30, 20],
			[105, 70, 30, 20],
		]);
		const col = new Column(
			[new Node(box), new Node({ ...box, alignSelf: 'end' })],
			{
				width: 200,
				height: 100,
				gap: 10,
				padding: 10,
				justifyContent: 'end',
				alignItems: 'center',
			},
		);
		expect(await flexBoxes(engine, col)).toEqual([
			[85, 40, 30, 20],
			[160, 70, 30, 20],
		]);
	},
);

testEngines(
	'$name grows a nested column to a taller sibling and pins its footer',
	async ({ engine }) => {
		const card = new Column(
			[
				new Node({ height: 20 }),
				new Column(
					[
						new Node({ height: 10 }),
						new Node({
							height: 20,
							marginTop: 'auto',
							backgroundColor: '#ff0000',
						}),
					],
					{ flex: 1, padding: 5, alignItems: 'stretch' },
				),
			],
			{ flex: 1, gap: 10, alignItems: 'stretch' },
		);
		const row = new Row([card, new Node({ width: 80, height: 150 })], {
			width: 300,
			gap: 20,
		});
		expect(await flexBoxes(engine, row)).toEqual([[5, 125, 190, 20]]);
	},
);

it('aligns a single fitted Typst label within the padded height of a flex row', async () => {
	const renderer = new Renderer({ margin: 0, size: [300, 200] });
	const label = new Text('Station', { fontSize: 12 });
	const { height } = await renderer.measure(label);
	const rows = (['start', 'center', 'end'] as const).map(
		(alignItems) =>
			new Row([new Text('Station', { fontSize: 12 })], {
				flex: 1,
				paddingTop: 9,
				paddingBottom: 3,
				alignItems,
			}),
	);
	renderer.add(new Column(rows, { height: 180 }));
	const { items } = await firstPage(new Uint8Array(await renderPdf(renderer)));
	const positions = items
		.filter((item) => item.str === 'Station')
		.map((item) => item.transform[5]);
	expect(positions).toHaveLength(3);
	// Each 60 pt row leaves 48 pt between its top and bottom padding.
	expect(positions[0] - positions[1]).toBeCloseTo(60 + (48 - height) / 2, 2);
	expect(positions[0] - positions[2]).toBeCloseTo(120 + 48 - height, 2);
});

it('shares Typst flex surplus after measuring a fitted label and a multiline sibling', async () => {
	const column = new Column(
		[
			new Row([new Text('Station')], {
				flex: 1,
				paddingTop: 12,
				alignItems: 'center',
				backgroundColor: '#ff0000',
			}),
			new Text('First\nSecond', {
				flex: 2,
				width: 120,
				backgroundColor: '#ff0000',
			}),
		],
		{ width: 120, height: 120 },
	);
	// The first item keeps its padding before the remaining space is split 1:2.
	expect(await flexBoxes(typst, column)).toEqual([
		[0, 0, 120, 48],
		[0, 48, 120, 72],
	]);
});

testEngines(
	'$name shares vertical surplus after bases and gaps',
	async ({ engine }) => {
		for (const size of [{ height: 180 }, { minHeight: 180 }]) {
			const col = new Column(
				[
					new Node({ flex: 1, flexBasis: 30, backgroundColor: '#ff0000' }),
					new Node({ flex: 2, backgroundColor: '#ff0000' }),
				],
				{ width: 120, ...size, gap: 10, padding: 10 },
			);
			expect(await flexBoxes(engine, col)).toEqual([
				[10, 10, 100, 70],
				[10, 90, 100, 80],
			]);
		}
	},
);

testEngines(
	'$name lets children override row stretching in either direction',
	async ({ engine }) => {
		const renderer = new engine.Renderer();
		for (const alignItems of [undefined, 'start'] as const) {
			const row = new Row({ width: 160, alignItems });
			for (const alignSelf of ['auto', 'start', 'stretch'] as const) {
				row.add(
					new Node({
						width: 40,
						height: 14,
						alignSelf,
						backgroundColor: '#ff0000',
					}),
				);
			}
			row.add(new Node({ width: 40, height: 50 }));
			renderer.add(row);
		}
		const { operations } = await firstPage(
			new Uint8Array(await renderPdf(renderer)),
		);
		const boxes = pdfFills(operations)
			.filter(({ color }) => color === '#ff0000')
			.sort((a, b) => b.bounds[3] - a.bounds[3] || a.bounds[0] - b.bounds[0]);
		expect(
			boxes.map(({ bounds }) => Math.round(bounds[3] - bounds[1])),
		).toEqual([50, 14, 50, 14, 14, 50]);
	},
);

testEngines(
	'$name shares free column space between auto margins inside padding',
	async ({ engine }) => {
		const renderer = new engine.Renderer();
		for (const height of [140, undefined]) {
			const column = new Column({
				width: 100,
				height,
				paddingTop: 8,
				paddingBottom: 12,
			});
			for (const marginTop of [0, 'auto', 'auto'] as const) {
				column.add(
					new Node({
						width: 40,
						height: 20,
						marginTop,
						backgroundColor: '#ff0000',
					}),
				);
			}
			renderer.add(column);
		}
		const { operations } = await firstPage(
			new Uint8Array(await renderPdf(renderer)),
		);
		const tops = pdfFills(operations)
			.filter(({ color }) => color === '#ff0000')
			.map(({ bounds }) => Math.round(renderer.pageHeight - bounds[3]));
		expect(tops).toEqual([44, 94, 144, 184, 204, 224]);
	},
);

testEngines(
	'$name renders absolute units and bare points on the same page',
	async ({ engine }) => {
		const renderer = new engine.Renderer({
			marginLeft: '0.5in',
			marginTop: '12px',
		});
		renderer.add(
			new Node({
				width: '2in',
				minHeight: 45,
				backgroundColor: '#ff0000',
			}),
		);
		renderer.add(
			new Node({
				width: 144,
				height: '60px',
				backgroundColor: '#ff0000',
			}),
		);
		const { operations } = await firstPage(
			new Uint8Array(await renderPdf(renderer)),
		);
		const boxes = pdfFills(operations).filter(
			({ color }) => color === '#ff0000',
		);
		expect(boxes).toHaveLength(2);
		for (const {
			bounds: [left, bottom, right, top],
		} of boxes) {
			expect(left).toBeCloseTo(36, 3);
			expect(right - left).toBeCloseTo(144, 3);
			expect(top - bottom).toBeCloseTo(45, 3);
		}
		expect(boxes[0].bounds[3]).toBeCloseTo(841.89 - 9, 2);
		expect(boxes[1].bounds[3]).toBeCloseTo(boxes[0].bounds[1], 3);
	},
);

it('uses node text option names, point units, and a 12 pt base in deltaToTypst', () => {
	const ops = [
		{ insert: 'Heading' },
		{ insert: '\n', attributes: { header: 1 } },
		{ insert: 'Label', attributes: { underline: true } },
	];
	const options = {
		fontFamily: 'DejaVu Sans',
		color: '#ff0000',
		textAlign: 'justify',
		lineHeight: 1.5,
	} as const;
	const source = deltaToTypst(ops, {
		...options,
		fontSize: '16px',
		textDecorationThickness: '0.125pc',
	});
	expect(source).toBe(
		deltaToTypst(ops, {
			...options,
			fontSize: 12,
			textDecorationThickness: 1.5,
		}),
	);
	expect(deltaToTypst(ops, { ...options, textDecorationThickness: 1.5 })).toBe(
		source,
	);
	expect(source).toContain('font: ("DejaVu Sans",');
	expect(source).toContain('size: 12pt');
	expect(source).toContain('fill: rgb(255, 0, 0)');
	expect(source).toContain('justify: true');
	expect(source).toContain('text.size * 1.5');
	expect(source).toContain('stroke: 1.5pt');
});

testEngines(
	'$name rounds the fill and borders without shifting the box',
	async ({ engine, name }) => {
		const renderer = new engine.Renderer({ marginLeft: 30, marginTop: 20 });
		const corners: NodeSettings[] = [
			{},
			{ borderRadius: '24px' },
			{
				borderRadius: ['40px', 8, 12, 4],
				borderTopRightRadius: 0,
			},
			{
				borderBottomLeftRadius: 18,
				backgroundColor: '#ff0',
				borderRight: '3pt solid #0f0',
			},
			{
				borderRadius: 15,
				border: '3pt solid #00f',
				borderTop: '9pt solid #f00',
			},
			{
				height: undefined,
				minHeight: 46,
				borderRadius: 15,
				border: '3pt solid #00f',
				borderTop: '9pt solid #f00',
				borderLeft: 'none',
			},
		];
		for (const settings of corners) {
			renderer.add(
				new Node({
					width: 100,
					height: 46,
					backgroundColor: '#00ffff',
					borderTop: '6pt solid #f00',
					borderRight: '3pt solid #00f',
					...settings,
				}),
			);
		}
		const row = new Row({
			width: 200,
			breakInside: 'avoid',
			alignItems: 'stretch',
		});
		row.add(
			new Node({
				...corners[5],
				width: 100,
				height: 30,
				minHeight: undefined,
				backgroundColor: '#00ffff',
			}),
		);
		row.add(new Node({ width: 90, height: 46 }));
		renderer.add(row);
		const uniformBorder: NodeSettings = {
			width: 100,
			borderRadius: 30,
			border: '6pt solid #ff000080',
			backgroundColor: '#00ffff',
		};
		renderer.add(new Node({ ...uniformBorder, height: 40 }));
		const uniformRow = new Row({
			width: 200,
			breakInside: 'avoid',
			alignItems: 'stretch',
		});
		uniformRow.add(new Node({ ...uniformBorder, height: 20 }));
		uniformRow.add(new Node({ width: 90, height: 44 }));
		renderer.add(uniformRow);
		// Reuse the same dimensions with matching, translucent and distinct paints.
		for (const borderTop of [
			'9pt solid #00f',
			'9pt solid #0000ff80',
			'9pt solid #0f0',
		] as const)
			renderer.add(
				new Node({
					...corners[4],
					width: 100,
					height: 46,
					borderTop,
					backgroundColor: '#ff0',
				}),
			);
		renderer.add(new PageBreak());
		const fragmentBorder: NodeSettings = {
			width: 100,
			borderRadius: 15,
			border: '3pt solid #00f',
			borderTop: '9pt solid #f00',
			borderRight: 'none',
			backgroundColor: '#00ffff',
		};
		const column = new Column({
			...fragmentBorder,
			breakInside: 'auto',
		});
		for (const label of ['FIRST', 'SECOND', 'THIRD'])
			column.add(new Text(label, { width: 80, height: 300 }));
		renderer.add(column);
		renderer.add(new PageBreak());
		renderer.add(new Node({ ...fragmentBorder, fillLastPage: true }));
		const task = getDocument({
			data: new Uint8Array(await renderPdf(renderer)),
		});
		try {
			const pdf = await task.promise;
			const factory = pdf.canvasFactory as {
				create(
					width: number,
					height: number,
				): {
					canvas: HTMLCanvasElement;
					context: CanvasRenderingContext2D;
				};
			};
			const renderPage = async (pageNumber: number) => {
				const page = await pdf.getPage(pageNumber);
				const viewport = page.getViewport({ scale: 1 });
				const { canvas, context } = factory.create(
					Math.ceil(viewport.width),
					Math.ceil(viewport.height),
				);
				await page.render({ canvas, viewport }).promise;
				return (x: number, y: number) => [
					...context.getImageData(x, y, 1, 1).data.slice(0, 3),
				];
			};
			const pixel = await renderPage(1);
			expect(pixel(32, 22)).toEqual([255, 0, 0]); // Square default.
			expect(pixel(32, 68)).toEqual([255, 255, 255]); // Rounded corner is empty.
			expect(pixel(80, 68)).toEqual([255, 0, 0]); // Top edge retains position and color.
			expect(pixel(128, 86)).toEqual([0, 0, 255]); // Right edge retains position and color.
			expect(pixel(32, 86)).toEqual([0, 255, 255]); // Left edge remains unbordered.
			expect(pixel(80, 87)).toEqual([0, 255, 255]); // Fill still covers the interior.
			expect(pixel(34, 116)).toEqual([255, 255, 255]); // Oversize top left.
			expect(pixel(42, 116)).toEqual([255, 255, 255]); // A lone corner may exceed half the height.
			expect(pixel(127, 114)).toEqual([255, 0, 0]); // Explicit zero at top right.
			expect(pixel(128, 156)).toEqual([255, 255, 255]); // Bottom right is rounded …
			expect(pixel(125, 153)).not.toEqual([255, 255, 255]); // … but less than top left.
			expect(pixel(30, 157)).toEqual([255, 255, 255]); // Inherited radius …
			expect(pixel(33, 154)).toEqual([0, 255, 255]); // … only a small bottom-left curve.
			expect(pixel(32, 201)).toEqual([255, 255, 255]); // Bottom left only, no global default.
			expect(pixel(80, 180)).toEqual([255, 255, 0]);
			expect(pixel(127, 201)).toEqual([0, 255, 0]); // No rounding on the opposite corner.
			expect(pixel(34, 211)).toEqual([255, 0, 0]); // Thick top extends further around the corner.
			expect(pixel(32, 214)).toEqual([0, 0, 255]); // Thin left still owns the rest of the join.
			expect(pixel(32, 260)).toEqual([255, 0, 0]); // No left border: top continues to the tangent.
			expect(pixel(32, 277)).toEqual([0, 255, 255]); // Left stays unbordered below the curve.
			expect(pixel(32, 306)).toEqual([255, 0, 0]); // The stretched cell uses the same corner join.
			expect(pixel(80, 340)).toEqual([0, 0, 255]); // Its bottom border follows the taller cell.
			expect(pixel(32, 344)).toEqual([255, 255, 255]); // The oversized uniform radius clamps to half the height.
			expect(pixel(80, 350)).toEqual([0, 255, 255]); // The fill isn't displaced by the stroke.
			for (const y of [343, 424]) {
				// Cyan behind translucent red, not white (which would leave red at 255).
				for (const channel of pixel(80, y))
					expect(channel).toBeCloseTo(127.5, -1);
			}
			expect(pixel(80, 430)).toEqual([0, 0, 255]);
			for (const channel of pixel(34, 479))
				expect(channel).toBeCloseTo(127.5, -1);
			expect(pixel(34, 525)).toEqual([0, 255, 0]);
			expect(pixel(80, 540)).toEqual([255, 255, 0]);
			expect(pdf.numPages).toBe(4);
			for (const [pageNumber, content] of [
				[2, ['FIRST', 'SECOND']],
				[3, ['THIRD']],
				[4, []],
			] as const) {
				const page = await pdf.getPage(pageNumber);
				const { items } = await page.getTextContent();
				expect(
					items.flatMap((item) =>
						'str' in item && item.str.trim() ? [item.str.trim()] : [],
					),
				).toEqual(content);
				const pixel = await renderPage(pageNumber);
				expect(pixel(32, 22)).toEqual([255, 255, 255]); // Rounded corner is empty.
				expect(pixel(80, 24)).toEqual([255, 0, 0]); // Top edge remains visible.
				expect(pixel(31, 48)).toEqual([0, 0, 255]); // Left edge remains visible.
				if (name === 'jsPDF') {
					expect(pixel(34, 27)).toEqual([255, 0, 0]); // Thick top takes more of the corner.
					expect(pixel(32, 30)).toEqual([0, 0, 255]);
				}
				expect(pixel(127, 30)).toEqual([255, 0, 0]); // Top tapers into the missing side.
				expect(pixel(127, 48)).toEqual([0, 255, 255]); // No border below the curve.
			}
		} finally {
			await task.destroy();
		}
	},
);

testEngines(
	'$name draws solid borders with independent sides and shared width units',
	async ({ engine }) => {
		const renderer = new engine.Renderer({ marginLeft: 32, marginTop: 24 });
		const row = new Row({
			width: 440,
			columnGap: 28,
			justifyContent: 'start',
		});
		const options: BorderSettings[] = [
			{ borderWidth: 7, borderColor: '#f00' },
			{ borderStyle: 'solid' },
			{ border: 'none', borderBottom: '5.5pt solid #0f0' },
			{
				borderRight: '6pt solid #00ffff80',
				borderBottom: '5.5pt solid #0f0',
				borderTop: 'none',
				border: '2pt solid #f00',
				borderWidth: 5.5,
				borderColor: '#00f',
			},
		];
		for (const border of options) {
			row.add(
				new Node({
					width: 88,
					height: 46,
					backgroundColor: '#eeeeee',
					...border,
				}),
			);
		}
		renderer.add(row);
		const { operations } = await firstPage(
			new Uint8Array(await renderPdf(renderer)),
		);
		const fills = pdfFills(operations);
		const defaultStroke = pdfStrokes(operations).find(
			({ color }) => color === '#000000',
		);
		if (defaultStroke) expect(defaultStroke.thickness).toBeCloseTo(1, 3);
		else
			expect(
				fills.some(
					({ color, bounds }) =>
						color === '#000000' && Math.abs(bounds[2] - bounds[0] - 1) < 0.005,
				),
			).toBe(true);
		const colored = fills.filter(
			({ color }) => !/^#([0-9a-f]{2})\1\1$/.test(color),
		);
		expect(colored.map(({ color }) => color).sort()).toEqual([
			'#0000ff',
			'#00ff00',
			'#00ff00',
			'#00ffff',
		]);
		const left = colored.find(({ color }) => color === '#0000ff');
		const right = colored.find(({ color }) => color === '#00ffff');
		assert(left && right);
		expect(left.bounds[0]).toBeCloseTo(380, 2);
		expect(left.bounds[2]).toBeCloseTo(385.5, 2);
		expect(right.bounds[0]).toBeCloseTo(462, 2);
		expect(right.bounds[2]).toBeCloseTo(468, 2);
		for (const bottom of colored.filter(({ color }) => color === '#00ff00')) {
			expect(bottom.bounds[1]).toBeCloseTo((297 * 72) / 25.4 - 70, 2);
			expect(bottom.bounds[3] - bottom.bounds[1]).toBeCloseTo(5.5, 2);
		}
	},
);

testEngines(
	'$name reserves border and padding space before paginating',
	async ({ engine }) => {
		for (const border of [false, true]) {
			const renderer = new engine.Renderer({
				marginTop: 0,
				marginBottom: 0,
				marginLeft: 32,
			});
			const pageHeight = renderer.pageHeight;
			renderer.add(new Node({ height: pageHeight - 56 }));
			renderer.add(
				new Column({
					width: 180,
					breakInside: 'avoid',
					paddingLeft: 5,
					paddingTop: 4,
					marginTop: 3,
					borderLeft: border ? '11pt solid #00f' : 'none',
					borderBottom: border ? '14pt solid #0f0' : 'none',
				}).add(new Text('MARKER', { width: 100, height: 45 })),
			);
			const { pages } = await extractPdfSnapshot(await renderPdf(renderer));
			expect(pages).toHaveLength(border ? 2 : 1);
			const marker = pages.at(-1)?.items.find(({ text }) => text === 'MARKER');
			assert(marker);
			expect(marker.x).toBeCloseTo(37 + (border ? 11 : 0), 1);
		}
	},
);

it('draws one jsPDF border per wrapped row fragment, not per line', async () => {
	const renderer = new jspdf.Renderer({ marginTop: 0, marginBottom: 0 });
	renderer.add(new Node({ height: 40 }));
	renderer.add(
		new Row({
			width: 180,
			flexWrap: 'wrap',
			borderTop: '18pt solid #f00',
			borderBottom: '32pt solid #0f0',
		}).add(
			...Array.from(
				{ length: 8 },
				(_, index) =>
					new Text(`ITEM ${index}`, {
						width: 120,
						height: 110,
					}),
			),
		),
	);
	const pdf = await renderPdf(renderer);
	const { pages } = await extractPdfSnapshot(pdf.slice(0));
	expect(pages.map(({ items }) => items.map(({ text }) => text))).toEqual([
		['ITEM 0', 'ITEM 1', 'ITEM 2', 'ITEM 3', 'ITEM 4', 'ITEM 5'],
		['ITEM 6', 'ITEM 7'],
	]);
	const { operations } = await firstPage(new Uint8Array(pdf));
	expect(
		pdfFills(operations).filter(({ color }) => color === '#ff0000'),
	).toHaveLength(1);
	expect(
		pdfFills(operations).filter(({ color }) => color === '#00ff00'),
	).toHaveLength(1);
});

testEngines('$name reports invalid border shorthand', async ({ engine }) => {
	const renderer = new engine.Renderer();
	renderer.add(new Node({ height: 20, border: '2pt solid #xyz' }));
	const { pdf, diagnostics } = await renderer.toArrayBuffer();
	expect(pdf).toBeNull();
	expect(diagnostics.errors).toMatchObject([
		{
			code: 'render-failed',
			message: expect.stringContaining('Invalid border shorthand'),
		},
	]);
});

it('preserves native Typst underline metrics for a custom font', async () => {
	const font = 'DejaVu Sans';
	const fontSize = 20;
	const render = await createTypstRenderer({
		fonts: [
			await readFile(new URL('./fixtures/DejaVuSans.ttf', import.meta.url)),
		],
	});
	for (const textDecorationThickness of [undefined, 2]) {
		const ops = [
			{
				insert: 'aaaa',
				attributes: { underline: true, font: 'Source Sans 3' },
			},
		];
		const stroke =
			textDecorationThickness === undefined
				? ''
				: `(stroke: ${textDecorationThickness}pt)`;
		const native = await firstPage(
			await render(
				`#set text(font: "${font}", size: ${fontSize}pt)\n#underline${stroke}[aaaa]`,
			),
		);
		const delta = await firstPage(
			await render(
				deltaToTypst(ops, {
					fontFamily: font,
					fontSize,
					textDecorationThickness,
				}),
			),
		);
		expect(delta.items[0].width).toBeCloseTo(native.items[0].width, 3);
		const [nativeStroke] = pdfStrokes(native.operations);
		const [deltaStroke] = pdfStrokes(delta.operations);
		expect(deltaStroke.thickness).toBeCloseTo(nativeStroke.thickness, 3);
		expect(delta.items[0].transform[5] - deltaStroke.top).toBeCloseTo(
			native.items[0].transform[5] - nativeStroke.top,
			3,
		);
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

testEngines(
	'$name keeps a rotated label on one line when it sets the row height',
	async ({ engine }) => {
		const renderer = new engine.Renderer({ marginBottom: 24, marginLeft: 24 });
		const text = 'UBERSICHT UBER DIE ABMESSUNGEN';
		const row = new Row({
			width: 501,
			justifyContent: 'start',
			columnGap: 8,
			alignItems: 'stretch',
		});
		row.add(
			new Text(text, {
				width: 40,
				paddingLeft: 4,
				paddingRight: 4,
				paddingTop: 6,
				paddingBottom: 12,
				fontSize: 9,
				fontWeight: 'bold',
				textAlign: 'center',
				writingMode: 'sideways-lr',
				alignSelf: 'stretch',
			}),
		);
		row.add(
			new Node({
				width: 453,
				minHeight: 140,
			}),
		);
		renderer.add(row);

		const { items } = await firstPage(
			new Uint8Array(await renderPdf(renderer)),
		);
		const lines = items.filter(({ str }) => str.trim());
		expect(lines.map(({ str }) => str.trim())).toEqual([text]);
		expect(lines[0].transform[1]).toBeGreaterThan(0);
		// The text plus padding needs more height than the neighbor's minimum.
		expect(lines[0].width).toBeGreaterThan(140 - 18);
	},
);

testEngines(
	'$name keeps the complete orientation example visible on the page',
	async ({ engine }) => {
		const renderer = new engine.Renderer({
			lang: 'en',
			marginTop: 0,
			marginBottom: 24,
			marginLeft: 24,
		});
		await textOrientationCase.build(renderer);
		const { pageCount, pages } = await extractPdfSnapshot(
			await renderPdf(renderer),
		);
		expect(pageCount).toBe(1);
		const page = pages[0];
		const anchors = page.items.filter(({ text }) => text === 'BOTTOM TO TOP');
		expect(anchors).toHaveLength(3);
		expect(anchors[0].y).toBeLessThan(anchors[1].y);
		expect(anchors[1].y).toBeLessThan(anchors[2].y);

		const labels = page.items.filter(({ text }) =>
			/^(A GUIDE|SIZES)/.test(text),
		);
		expect(labels.map(({ text }) => text.trim())).toEqual([
			'A GUIDE TO PRINTED PAGE',
			'SIZES',
			'A GUIDE TO PRINTED PAGE SIZES',
		]);
		// With 18 pt of vertical padding, the whole label cannot fit the 140 pt box.
		expect(labels[2].width).toBeGreaterThan(140 - 18);
		expect(labels[2].width).toBeLessThan(220 - 18);
		for (const item of page.items) {
			expect(item.x).toBeGreaterThanOrEqual(0);
			expect(item.y).toBeGreaterThanOrEqual(0);
			expect(item.x).toBeLessThan(page.width);
			expect(item.y).toBeLessThan(page.height);
		}
	},
);

it('rejects a nested list without a parent item', () => {
	expect(() => new UnorderedList([new OrderedList(['Orphan'])])).toThrow(
		/preceding text item/,
	);
});

testEngines(
	'$name nests styled lists and restarts consecutive numbered lists',
	async ({ engine, name }) => {
		const url = 'https://example.com/ink';
		const renderer = new engine.Renderer({ fontSize: 14 }).add(
			new OrderedList([
				'Start',
				new UnorderedList(
					[
						[{ text: 'Ink', fontWeight: 'bold', href: url }],
						new OrderedList(['Blue', 'Red']),
						'Paper',
					],
					{ fontSize: 10, lineHeight: 2, gap: 3 },
				),
				new OrderedList(['Test']),
				new OrderedList(['Other']),
				'End',
			]),
		);
		const { items, text, links, structure } = await firstPage(
			new Uint8Array(await renderPdf(renderer)),
		);
		expect(text.join('').replace(/\s|•/g, '')).toBe(
			'1.StartInk1.Blue2.RedPaper1.Test1.Other2.End',
		);
		expect(links).toContain(url);
		const find = (label: string) => {
			const item = items.find((i) => i.str.includes(label));
			assert(item, label);
			return item;
		};
		expect(find('Blue').height).toBeCloseTo(10);
		expect(find('Blue').transform[5] - find('Red').transform[5]).toBeCloseTo(
			23,
		);
		expect(find('Blue').transform[4]).toBeGreaterThan(find('Ink').transform[4]);
		expect(find('Other').transform[4]).toBeCloseTo(find('Test').transform[4]);
		expect(find('End').height).toBeCloseTo(14);
		if (name === 'Typst') {
			const tags = JSON.stringify(structure);
			expect(tags.match(/"role":"L"/g)).toHaveLength(5);
			expect(tags.match(/"role":"LI"/g)).toHaveLength(8);
		}
	},
);

testEngines(
	'$name continues nested numbering across pages and resumes the parent',
	async ({ engine }) => {
		const labels = Array.from({ length: 35 }, (_, i) => `Entry${i}`);
		const renderer = new engine.Renderer({
			size: [240, 210],
			fontSize: 12,
		}).add(new OrderedList(['Begin', new OrderedList(labels), 'Finish']));
		const task = getDocument({
			data: new Uint8Array(await renderPdf(renderer)),
		});
		try {
			const pdf = await task.promise;
			expect(pdf.numPages).toBeGreaterThan(2);
			let text = '';
			for (let number = 1; number <= pdf.numPages; number++) {
				const { items } = await (await pdf.getPage(number)).getTextContent();
				for (const item of items) if ('str' in item) text += item.str;
			}
			expect(text.replace(/\s/g, '')).toBe(
				`1.Begin${labels.map((label, i) => `${i + 1}.${label}`).join('')}2.Finish`,
			);
		} finally {
			await task.destroy();
		}
	},
);

it('aligns the outer list with body text and indents nested items without losing numbering', async () => {
	const renderer = new Renderer({ lang: 'de' });
	renderer.add(
		new Delta(
			[
				{ insert: 'Ausgangslage' },
				{ insert: '\n', attributes: { header: 2 } },
				{ insert: 'Erste Maßnahme\n', attributes: { list: 'ordered' } },
				{ insert: 'Unterpunkt\n', attributes: { list: 'bullet', indent: 1 } },
				{ insert: 'Letzter Listeneintrag\n', attributes: { list: 'ordered' } },
				{ insert: 'Absatz nach der Liste\n' },
			],
			{ fontSize: 9, lineHeight: 1.5, textAlign: 'justify' },
		),
	);
	const { items } = await firstPage(new Uint8Array(await renderPdf(renderer)));
	const find = (text: string) => {
		const item = items.find((item) => item.str.includes(text));
		assert(item, text);
		return item;
	};
	const last = find('Letzter Listeneintrag');
	const next = find('Absatz nach der Liste');
	const firstMarker = items.find((item) => item.str.trim() === '1.');
	const lastMarker = items.find((item) => item.str.trim() === '2.');
	expect(firstMarker?.transform[4]).toBeCloseTo(next.transform[4], 2);
	expect(lastMarker?.transform[4]).toBeCloseTo(next.transform[4], 2);
	const nesting =
		find('Unterpunkt').transform[4] - find('Erste Maßnahme').transform[4];
	expect(nesting).toBeGreaterThan(10);
	expect(nesting).toBeLessThan(20);
	expect(last.transform[5] - next.transform[5]).toBeGreaterThan(next.height);
});

it.each(['jspdf', 'typst', 'typst-util'])(
	'aligns double-digit and wrapped list items, with configurable spacing in %s',
	async (backend) => {
		const firstLink = 'https://example.org/first-item';
		const link = 'https://example.org/tenth-item';
		const ops = [
			{ insert: '1.\n10.\nWelcome\n' },
			{
				insert: 'Alpha words leading almost all the way to the edge',
				attributes: { link: firstLink },
			},
			{ insert: '\n', attributes: { list: 'ordered' as const } },
			...Array.from({ length: 9 }, (_, i) => [
				{
					insert: `Value ${i + 2}`,
					attributes: { link: i === 8 ? link : undefined },
				},
				{ insert: '\n', attributes: { list: 'ordered' as const } },
			]).flat(),
		];
		async function render(gap: number) {
			if (backend === 'jspdf') {
				const renderer = new JsPdfRenderer({ orderedList: { gap: gap + 1 } });
				return new Uint8Array(
					await renderPdf(
						renderer.add(
							new Delta(ops, {
								width: 128,
								orderedList: { gap },
							}),
						),
					),
				);
			}
			if (backend === 'typst') {
				const renderer = new Renderer({ orderedList: { gap } });
				return new Uint8Array(
					await renderPdf(renderer.add(new Delta(ops, { width: 128 }))),
				);
			}
			return renderTypst(
				`#set page(width: 158pt, height: 600pt, margin: 15pt)\n${deltaToTypst(ops, { fontSize: 12, orderedList: { gap } })}`,
			);
		}
		const [tight, spaced] = await Promise.all(
			[0, 8].map(async (gap) => firstPage(await render(gap))),
		);
		type Items = typeof tight.items;
		const label = (items: Items, text: string) => {
			const item = items.find((item) => item.str.trim().startsWith(text));
			assert(item, text);
			return item;
		};
		const continuation = spaced.items.find((item) =>
			item.str.endsWith('the edge'),
		);
		const welcome = label(spaced.items, 'Welcome');
		assert(continuation);
		const [controlOne, controlTen] = spaced.items.filter(
			({ str, transform }) => str.trim() && transform[5] > welcome.transform[5],
		);
		const listItems = spaced.items.filter(
			({ transform }) => transform[5] < welcome.transform[5],
		);
		const first = label(listItems, '1.');
		const last = label(listItems, '10.');
		expect(last.transform[4]).toBeCloseTo(welcome.transform[4], 2);
		expect(first.transform[4] + controlOne.width).toBeCloseTo(
			last.transform[4] + controlTen.width,
			2,
		);
		// PDF.js can combine the marker and body into one text item. The
		// explicit link annotations still start at the exact body position.
		const firstBody = spaced.annotations.find(({ url }) => url === firstLink);
		const tenth = spaced.annotations.find(({ url }) => url === link);
		expect(continuation.transform[4]).toBeCloseTo(firstBody.rect[0], 1);
		expect(tenth.rect[0]).toBeCloseTo(firstBody.rect[0], 1);
		const advance = (items: Items) =>
			label(items, '9.').transform[5] -
			label([...items].reverse(), '10.').transform[5];
		expect(advance(spaced.items) - advance(tight.items)).toBeCloseTo(8, 1);
	},
);

testEngines(
	'$name aligns rich lines and links without moving the marker column',
	async ({ engine }) => {
		const renderer = new engine.Renderer({
			margin: 20,
			orderedList: { paddingLeft: 6 },
			lang: 'en-GB',
		});
		for (const textAlign of ['left', 'center', 'right'] as const) {
			const settings = { width: 160, textAlign };
			renderer.add(
				new Paragraph(
					[
						{ text: 'Rich', fontWeight: 'bold' },
						{ text: ' link', href: 'https://example.org/' },
					],
					settings,
				),
				new OrderedList(
					[
						'First',
						new UnorderedList(['Sub']),
						new UnorderedList(['Override'], { textAlign: 'left' }),
					],
					{ ...settings, paddingLeft: 10 },
				),
				new Delta(
					[
						{ insert: 'Last' },
						{ insert: '\n', attributes: { list: 'ordered' } },
					],
					{ ...settings, orderedList: { paddingLeft: 15 } },
				),
			);
		}
		const { items, annotations } = await firstPage(
			new Uint8Array(await renderPdf(renderer)),
		);
		const labels = (name: string) =>
			items.filter((item) => item.str.trim() === name);
		const [left, center, right] = labels('Sub');
		expect(right.transform[4] + right.width).toBeCloseTo(180, 1);
		expect(center.transform[4] + center.width / 2).toBeCloseTo(
			(left.transform[4] + 180) / 2,
			1,
		);
		expect(labels('Override')).toHaveLength(3);
		for (const item of labels('Override'))
			expect(item.transform[4]).toBeCloseTo(left.transform[4], 1);
		const markers = items.filter((item) => item.str.startsWith('1.'));
		expect(markers.map((i) => Math.round(i.transform[4]))).toEqual([
			30, 35, 30, 35, 30, 35,
		]);
		for (const label of ['First', 'Last']) {
			const end = labels(label).at(-1);
			assert(end);
			expect(end.transform[4] + end.width).toBeCloseTo(180, 1);
		}
		const rich = items.filter((item) => item.str.startsWith('Rich'));
		const edges = annotations.map((a) => a.rect[2]).sort((a, b) => a - b);
		expect(rich[0].transform[4]).toBeCloseTo(20, 1);
		expect((rich[1].transform[4] + edges[1]) / 2).toBeCloseTo(100, 1);
		expect(edges[2]).toBeCloseTo(180, 1);
	},
);

testEngines(
	'$name right-aligns each wrapped line independently',
	async ({ engine }) => {
		const renderer = new engine.Renderer({ margin: 20 }).add(
			new Paragraph('Alpha beta gamma delta', {
				width: 65,
				textAlign: 'right',
			}),
		);
		const { items } = await firstPage(
			new Uint8Array(await renderPdf(renderer)),
		);
		const lines = items.filter((i) => i.str.trim());
		expect(lines.length).toBeGreaterThan(1);
		for (const line of lines)
			expect(line.transform[4] + line.width).toBeCloseTo(85, 1);
	},
);

testEngines(
	'$name applies list padding once per level and keeps Delta box padding separate',
	async ({ engine }) => {
		const renderer = new engine.Renderer({
			margin: 20,
			orderedList: { paddingLeft: 9 },
		}).add(
			new OrderedList(['Default']),
			new OrderedList(['Shorthand'], { padding: 5 }),
			new OrderedList(['Side'], { padding: 5, paddingLeft: 0 }),
			new OrderedList(
				[
					'Parent',
					new OrderedList(['A'], { paddingLeft: 0 }),
					new OrderedList(['B']),
					new OrderedList(['C'], { paddingLeft: '0.25in' }),
				],
				{ paddingLeft: 12 },
			),
			new Delta(
				[
					{ insert: 'Delta' },
					{ insert: '\n', attributes: { list: 'ordered' } },
				],
				{ paddingLeft: 4, orderedList: { paddingLeft: 7 } },
			),
		);
		const { items } = await firstPage(
			new Uint8Array(await renderPdf(renderer)),
		);
		const positions = items
			.filter((i) => i.str.startsWith('1.'))
			.map((i) => i.transform[4]);
		const [defaults, shorthand, side, parent, a, b, c, delta] = positions;
		expect([defaults, shorthand, side, parent, delta].map(Math.round)).toEqual([
			29, 25, 20, 32, 31,
		]);
		expect(b - a).toBeCloseTo(9, 1);
		expect(c - a).toBeCloseTo(18, 1);
	},
);

testEngines(
	'$name keeps ordered and unordered list styles independent',
	async ({ engine }) => {
		const url = 'https://example.org/';
		const markers = ['one', 'two', 'three', 'four'];
		async function render(custom: boolean) {
			const renderer = new engine.Renderer(
				custom
					? {
							orderedList: { paddingLeft: 11, gap: 19 },
							unorderedList: { paddingLeft: 23, gap: 8 },
						}
					: {},
			);
			const ops = markers.flatMap((name, index) => [
				{ insert: name, attributes: { link: `${url}${name}` } },
				{
					insert: '\n',
					attributes: {
						list: index < 2 ? ('ordered' as const) : ('bullet' as const),
					},
				},
			]);
			renderer.add(new Delta(ops, custom ? { orderedList: { gap: 3 } } : {}));
			const { annotations } = await firstPage(
				new Uint8Array(await renderPdf(renderer)),
			);
			return markers.map(
				(name) =>
					annotations.find(({ url: link }) => link === `${url}${name}`).rect,
			);
		}
		const [baseline, custom] = await Promise.all([render(false), render(true)]);
		for (const [index, indent, gap] of [
			[0, 11, 3],
			[2, 23, 8],
		]) {
			expect(custom[index][0] - baseline[index][0]).toBeCloseTo(indent, 1);
			expect(custom[index + 1][0] - baseline[index + 1][0]).toBeCloseTo(
				indent,
				1,
			);
			const baselineAdvance = baseline[index][3] - baseline[index + 1][3];
			expect(
				custom[index][3] - custom[index + 1][3] - baselineAdvance,
			).toBeCloseTo(gap, 1);
		}
	},
);

it.each(['jspdf', 'typst', 'typst-util'])(
	'renders shared heading defaults and overrides in %s',
	async (backend) => {
		const ops = [
			{ insert: 'Heading one ' },
			{ insert: 'One regular', attributes: { bold: false } },
			{ insert: '\n', attributes: { header: 1 } },
			{ insert: 'Heading two ' },
			{ insert: 'Two bold', attributes: { size: 10, bold: true } },
			{ insert: '\n', attributes: { header: 2 } },
			{ insert: 'Heading three' },
			{ insert: '\n', attributes: { header: 3 } },
			{ insert: 'Body text\n' },
		];
		async function render(margins: HeadingStyle) {
			const options = {
				fontSize: 10,
				headings: {
					2: { fontSize: 19, fontWeight: 'normal' as const, ...margins },
				},
			};
			const rendererOptions = {
				fontSize: 13,
				headings: { 2: { fontSize: 22 } },
			};
			if (backend === 'jspdf') {
				const renderer = new JsPdfRenderer(rendererOptions);
				renderer.add(
					new Delta(ops, {
						...options,
						fontFamily: 'helvetica',
						width: 420,
					}),
				);
				return firstPage(new Uint8Array(await renderPdf(renderer)));
			}
			if (backend === 'typst') {
				const renderer = new Renderer(rendererOptions);
				renderer.add(new Delta(ops, options));
				return firstPage(new Uint8Array(await renderPdf(renderer)));
			}
			return firstPage(await renderTypst(deltaToTypst(ops, options)));
		}
		const { items } = await render({ marginTop: 12, marginBottom: 27 });
		const zero = (await render({ marginTop: 0, marginBottom: 0 })).items;
		const defaults = (await render({})).items;
		const find = (text: string, from = items) => {
			const item = from.find((item) => item.str.trim() === text);
			assert(item, `Missing text: ${text}`);
			return item;
		};
		for (const [text, size] of [
			['Heading one', 16],
			['Heading two', 19],
			['Two bold', 19],
			['Heading three', 12.5],
			['Body text', 10],
		] as const) {
			expect(find(text).height).toBeCloseTo(size, 2);
		}
		const bold = find('Heading one').fontName;
		const regular = find('Body text').fontName;
		expect(bold).not.toBe(regular);
		for (const text of ['Heading three', 'Two bold'])
			expect(find(text).fontName).toBe(bold);
		for (const text of ['Heading two', 'One regular'])
			expect(find(text).fontName).toBe(regular);
		const gaps = (from: typeof items) => {
			const y = (text: string) => find(text, from).transform[5];
			return [
				y('Heading one') - y('Heading two'),
				y('Heading two') - y('Heading three'),
			];
		};
		const noMargins = gaps(zero);
		// H1 already leaves 4.8 pt below it and H3 requires 7.5 pt above it.
		for (const [from, expected] of [
			[items, [12 - 4.8, 27 - 7.5]],
			[defaults, [11.4 - 4.8, 0]],
		] as const) {
			for (const [i, gap] of gaps(from).entries()) {
				expect(gap - noMargins[i]).toBeCloseTo(expected[i], 2);
			}
		}
	},
);

it.each(['jspdf', 'typst', 'typst-util'])(
	'shifts Quill heading styles and caps them at H6 in %s',
	async (backend) => {
		const ops = [1, 2, 3, 4, 5, 6, 7].flatMap((header) => [
			{ insert: `Entry ${header}` },
			{ insert: '\n', attributes: { header } },
		]);
		const options = {
			fontSize: 10,
			headingStartLevel: 4 as const,
			headings: {
				4: { fontSize: 17 },
				5: { fontSize: 14 },
				6: { fontSize: 12 },
			},
		};
		let bytes: Uint8Array;
		if (backend === 'jspdf') {
			const renderer = new JsPdfRenderer();
			renderer.add(new Delta(ops, options));
			bytes = new Uint8Array(await renderPdf(renderer));
		} else if (backend === 'typst') {
			const renderer = new Renderer();
			renderer.add(new Delta(ops, options));
			bytes = new Uint8Array(await renderPdf(renderer));
		} else {
			bytes = await renderTypst(deltaToTypst(ops, options));
		}
		const { items } = await firstPage(bytes);
		for (const [index, size] of [17, 14, 12, 12, 12, 12, 10].entries()) {
			const item = items.find(
				(item) => item.str.trim() === `Entry ${index + 1}`,
			);
			assert(item);
			expect(item.height).toBeCloseTo(size, 2);
		}
	},
);

it.each(['jspdf', 'typst'])(
	'shares renderer font size and heading styles between plain text and Delta in %s',
	async (backend) => {
		const delta = [
			{ insert: 'Delta heading' },
			{ insert: '\n', attributes: { header: 2 } },
			{ insert: 'Delta body\n' },
		];
		const textHeadings: [string, TextSettings][] = [
			['Default heading', { headingLevel: 1 }],
			['Global heading', { headingLevel: 2 }],
			[
				'Local heading',
				{
					headingLevel: 2,
					fontSize: 17,
					fontWeight: 'bold',
					marginTop: 0,
					marginBottom: 0,
				},
			],
		];
		async function render(marginTop: number, marginBottom: number) {
			const options = {
				fontSize: '20px',
				headings: {
					2: { fontSize: 21, fontWeight: 'normal', marginTop, marginBottom },
				},
			} as const;
			const deltaSettings = {
				headings: { 2: { fontWeight: 'bold' as const } },
				width: 320,
			};
			const renderer =
				backend === 'jspdf'
					? new jspdf.Renderer(options)
					: new typst.Renderer(options);
			for (const [text, options] of textHeadings)
				renderer.add(new Text(text, { ...options, width: 320 }));
			renderer.add(new Delta(delta, deltaSettings));
			renderer.add(new Text('Plain body', { width: 320 }));
			return firstPage(new Uint8Array(await renderPdf(renderer)));
		}
		const { items, structure } = await render(9, 13);
		const zero = (await render(0, 0)).items;
		const find = (text: string, from = items) => {
			const item = from.find((item) => item.str.trim() === text);
			assert(item, `Missing text: ${text}`);
			return item;
		};
		for (const [text, size] of [
			['Default heading', 24],
			['Global heading', 21],
			['Local heading', 17],
			['Delta heading', 21],
			['Delta body', 15],
			['Plain body', 15],
		] as const) {
			expect(find(text).height).toBeCloseTo(size, 2);
		}
		expect(find('Global heading').fontName).toBe(find('Plain body').fontName);
		expect(find('Local heading').fontName).toBe(
			find('Default heading').fontName,
		);
		expect(find('Delta heading').fontName).toBe(find('Local heading').fontName);
		expect(find('Delta heading').fontName).not.toBe(
			find('Global heading').fontName,
		);
		const gap = (a: string, b: string, from: typeof items) =>
			find(a, from).transform[5] - find(b, from).transform[5];
		for (const [a, b, margin] of [
			['Default heading', 'Global heading', 9 - 24 * 0.3],
			['Global heading', 'Local heading', 13],
			['Local heading', 'Delta heading', 9],
			['Delta heading', 'Delta body', 13],
		] as const) {
			expect(gap(a, b, items) - gap(a, b, zero)).toBeCloseTo(margin, 2);
		}
		if (backend === 'typst') {
			const roles = (node: typeof structure): string[] => [
				node.role,
				...node.children.flatMap((child) =>
					'role' in child ? roles(child) : [],
				),
			];
			expect(roles(structure).filter((role) => /^(H\d|P)$/.test(role))).toEqual(
				['H1', 'H2', 'H2', 'H2', 'P', 'P'],
			);
		} else expect(structure).toBeNull();
	},
);

it.each(['jspdf', 'typst'])(
	'applies breakAfter and its heading default in %s',
	async (backend) => {
		for (const [settings, keepsNext] of [
			[{ headingLevel: 2 }, true],
			[{ headingLevel: 2, breakAfter: 'auto' }, false],
			[{ breakAfter: 'avoid' }, true],
			[{}, false],
		] satisfies [TextSettings, boolean][]) {
			const renderer =
				backend === 'jspdf'
					? new jspdf.Renderer({ marginTop: 0, marginBottom: 0 })
					: new typst.Renderer({ marginTop: 0, marginBottom: 0 });
			const nodes: [string, TextSettings][] = [
				['Page filler', { minHeight: 815 }],
				['Label', { marginTop: 0, marginBottom: 0, ...settings }],
				['Next paragraph', { minHeight: 24 }],
			];
			for (const [text, settings] of nodes)
				renderer.add(new Text(text, { width: 320, ...settings }));
			const task = getDocument({
				data: new Uint8Array(await renderPdf(renderer)),
				standardFontDataUrl: new URL(
					'../node_modules/pdfjs-dist/standard_fonts/',
					import.meta.url,
				).pathname,
			});
			try {
				const pdf = await task.promise;
				expect(pdf.numPages).toBe(2);
				const pages = await Promise.all(
					[1, 2].map(async (number) =>
						(await (await pdf.getPage(number)).getTextContent()).items.flatMap(
							(item) => ('str' in item && item.str ? [item.str] : []),
						),
					),
				);
				expect(pages).toEqual(
					keepsNext
						? [['Page filler'], ['Label', 'Next paragraph']]
						: [['Page filler', 'Label'], ['Next paragraph']],
				);
			} finally {
				await task.destroy();
			}
		}
	},
);

it.each([
	['jsPDF page body', jspdf, false],
	['Typst page body', typst, false],
	['jsPDF splittable column', jspdf, true],
	['Typst splittable column', typst, true],
] as const)(
	'places text margins outside the box and discards them at page edges in a %s',
	async (_, engine, nested) => {
		const renderer = new engine.Renderer({ marginTop: 0, marginBottom: 0 });
		const parent = nested
			? new Column({
					breakInside: 'auto',
					width: 220,
				})
			: renderer;
		if (parent instanceof Column) renderer.add(parent);
		const add = (
			label: string,
			fixedHeight: number,
			marginTop: number,
			marginBottom: number,
		) => {
			const settings: TextSettings = {
				width: 220,
				height: `${fixedHeight}mm` as const,
				paddingTop: 4,
				marginTop,
				marginBottom,
				backgroundColor: '#c6e4ff',
			};
			parent.add(new Text(label, settings));
		};
		add('First', 20, 40, 8);
		add('Second', 260, 12, 80);
		// The third box would fit without the adjoining gap, but not with it.
		add('Automatic', 10, 32, 16);
		parent.add(new PageBreak());
		add('Explicit', 20, 44, 0);
		const task = getDocument({
			data: new Uint8Array(await renderPdf(renderer)),
			standardFontDataUrl: new URL(
				'../node_modules/pdfjs-dist/standard_fonts/',
				import.meta.url,
			).pathname,
		});
		try {
			const pdf = await task.promise;
			expect(pdf.numPages).toBe(3);
			for (const [index, labels] of [
				['First', 'Second'],
				['Automatic'],
				['Explicit'],
			].entries()) {
				const page = await pdf.getPage(index + 1);
				const { items } = await page.getTextContent();
				const text = items.flatMap((item) =>
					'str' in item && item.str ? [item] : [],
				);
				expect(text.map((item) => item.str)).toEqual(labels);
				const { fnArray, argsArray } = await page.getOperatorList();
				let matrix = [1, 0, 0, 1, 0, 0];
				const stack: number[][] = [];
				const boxes = fnArray
					.flatMap((op, i) => {
						const args = argsArray[i];
						if (op === OPS.save) stack.push(matrix);
						else if (op === OPS.restore) {
							const saved = stack.pop();
							assert(saved);
							matrix = saved;
						} else if (op === OPS.transform)
							matrix = Util.transform(matrix, args);
						else if (op === OPS.constructPath && args[0] === OPS.fill) {
							const bounds = [Infinity, Infinity, -Infinity, -Infinity];
							Util.axialAlignedBoundingBox(args[2], matrix, bounds);
							return [bounds];
						}
						return [];
					})
					.slice(1);
				expect(boxes).toHaveLength(labels.length);
				const pt = (mm: number) => (mm * 72) / 25.4;
				expect(boxes[0][3]).toBeCloseTo(page.view[3], 1);
				expect(boxes[0][3] - boxes[0][1]).toBeCloseTo(
					pt(index === 1 ? 10 : 20),
					1,
				);
				if (index === 0) {
					expect(boxes[0][1] - boxes[1][3]).toBeCloseTo(12, 1);
					expect(boxes[1][3] - boxes[1][1]).toBeCloseTo(pt(260), 1);
					expect(boxes[0][3] - text[0].transform[5]).toBeCloseTo(
						boxes[1][3] - text[1].transform[5],
						1,
					);
				}
			}
		} finally {
			await task.destroy();
		}
	},
);

it.each(['jspdf', 'typst'])(
	'discards Quill heading margins at page edges but keeps interior gaps in %s',
	async (backend) => {
		const ops = [
			{ insert: 'Intro\nHeading' },
			{ insert: '\n', attributes: { header: 1 } },
			{ insert: '\nBody\nFinal' },
			{ insert: '\n', attributes: { header: 2 } },
		];
		async function render(margins: boolean) {
			const renderer =
				backend === 'jspdf'
					? new jspdf.Renderer({ marginTop: 0, marginBottom: 0 })
					: new typst.Renderer({ marginTop: 0, marginBottom: 0 });
			const filler = { width: 320, height: 809 };
			const settings = {
				width: 320,
				headings: {
					1: {
						fontSize: 16,
						marginTop: margins ? 45 : 0,
						marginBottom: margins ? 7 : 0,
					},
					2: {
						fontSize: 16,
						marginTop: margins ? 9 : 0,
						marginBottom: margins ? 900 : 0,
					},
				},
			};
			renderer.add(new Text('Filler', filler));
			renderer.add(new Delta(ops, settings));
			const task = getDocument({
				data: new Uint8Array(await renderPdf(renderer)),
				standardFontDataUrl: new URL(
					'../node_modules/pdfjs-dist/standard_fonts/',
					import.meta.url,
				).pathname,
			});
			try {
				const pdf = await task.promise;
				expect(pdf.numPages).toBe(2);
				const pages = await Promise.all(
					[1, 2].map(async (n) =>
						(await (await pdf.getPage(n)).getTextContent()).items.flatMap(
							(item) => ('str' in item && item.str ? [item] : []),
						),
					),
				);
				expect(pages.map((items) => items.map((item) => item.str))).toEqual([
					['Filler', 'Intro'],
					['Heading', 'Body', 'Final'],
				]);
				return pages[1].map((item) => item.transform[5]);
			} finally {
				await task.destroy();
			}
		}
		const [heading, body, final] = await render(true);
		const [zeroHeading, zeroBody, zeroFinal] = await render(false);
		expect(heading).toBeCloseTo(zeroHeading, 2);
		expect(heading - body - (zeroHeading - zeroBody)).toBeCloseTo(7, 2);
		expect(body - final - (zeroBody - zeroFinal)).toBeCloseTo(9, 2);
	},
);

it.each(['jspdf', 'typst'])(
	'drops leading Quill blanks on first and continuation pages in %s',
	async (backend) => {
		async function render(blanks: string) {
			const renderer =
				backend === 'jspdf'
					? new jspdf.Renderer({ marginTop: 0, marginBottom: 0 })
					: new typst.Renderer({ marginTop: 0, marginBottom: 0 });
			const first = [{ insert: `${blanks}First\n` }];
			const continued = [{ insert: `Before\n${blanks}After\n${blanks}End\n` }];
			const settings = { width: 320, fontSize: 12 };
			// Leave room for Before but not After on page one in both engines.
			const filler = { width: 320, height: 806 };
			renderer.add(new Delta(first, settings));
			renderer.add(new Text('Filler', filler));
			renderer.add(new Delta(continued, settings));
			const task = getDocument({
				data: new Uint8Array(await renderPdf(renderer)),
				standardFontDataUrl: new URL(
					'../node_modules/pdfjs-dist/standard_fonts/',
					import.meta.url,
				).pathname,
			});
			try {
				const pdf = await task.promise;
				expect(pdf.numPages).toBe(2);
				const pages = await Promise.all(
					[1, 2].map(async (n) =>
						(await (await pdf.getPage(n)).getTextContent()).items.flatMap(
							(item) => ('str' in item && item.str ? [item] : []),
						),
					),
				);
				expect(pages.map((items) => items.map((item) => item.str))).toEqual([
					['First', 'Filler', 'Before'],
					['After', 'End'],
				]);
				return [
					pages[0][0].transform[5],
					...pages[1].map((item) => item.transform[5]),
				];
			} finally {
				await task.destroy();
			}
		}
		const [first, after, end] = await render('\n\n');
		const [referenceFirst, referenceAfter, referenceEnd] = await render('');
		expect(first).toBeCloseTo(referenceFirst, 2);
		expect(after).toBeCloseTo(referenceAfter, 2);
		expect(referenceEnd - end).toBeCloseTo(2 * 12 * 1.4, 2);
	},
);

it('does not propagate the final child margin through a nested column', async () => {
	async function gap(marginBottom: number) {
		const renderer = new Renderer();
		renderer.add(
			new Column({ breakInside: 'auto', width: 300 }).add(
				new Column({ width: 280 }).add(
					new Column({ width: 250, marginBottom }).add(new Text('Matrixende')),
				),
				new Text('Folgende Überschrift'),
			),
		);
		const { items } = await firstPage(
			new Uint8Array(await renderPdf(renderer)),
		);
		const end = items.find((item) => item.str === 'Matrixende');
		const heading = items.find((item) => item.str === 'Folgende Überschrift');
		assert(end && heading);
		return end.transform[5] - heading.transform[5];
	}
	expect(await gap(12)).toBeCloseTo(await gap(0), 1);
});

it.each([
	['jsPDF page body', jspdf, false],
	['Typst page body', typst, false],
	['jsPDF splittable column', jspdf, true],
	['Typst splittable column', typst, true],
] as const)(
	'fits siblings using one collapsed gap and omits empty boxes in a %s',
	async (_, engine, nested) => {
		const renderer = new engine.Renderer({ marginTop: 0, marginBottom: 0 });
		const parent = nested
			? new Column({
					breakInside: 'auto',
					width: 200,
				})
			: renderer;
		if (parent instanceof Column) renderer.add(parent);
		const add = (node: Node) => parent.add(node);
		const start = (label: string, height: number, settings: TextSettings) =>
			new Text(label, {
				width: 180,
				height: height,
				...settings,
			});
		const empty = new Node({
			marginTop: 200,
			marginBottom: 200,
		});
		const marker = new PageBreak();
		add(start('First', 390, { marginTop: 60, marginBottom: 8 }));
		add(empty);
		add(
			start('Fits after collapse', 438, { marginTop: 12, marginBottom: 300 }),
		);
		add(marker);
		add(start('After explicit break', 20, { marginTop: 300 }));
		const { pdf: buffer, diagnostics } = await renderer.toArrayBuffer();
		assert(buffer, JSON.stringify(diagnostics.errors));
		const pdf = getDocument({
			data: new Uint8Array(buffer),
		});
		try {
			const document = await pdf.promise;
			expect(document.numPages).toBe(2);
			const first = (
				await (await document.getPage(1)).getTextContent()
			).items.flatMap((item) => ('str' in item && item.str ? [item] : []));
			const second = (
				await (await document.getPage(2)).getTextContent()
			).items.flatMap((item) => ('str' in item && item.str ? [item] : []));
			expect(first.map(({ str }) => str)).toEqual([
				'First',
				'Fits after collapse',
			]);
			expect(second.map(({ str }) => str)).toEqual(['After explicit break']);
			expect(first[0].transform[5] - first[1].transform[5]).toBeCloseTo(402, 2);
			expect(second[0].transform[5]).toBeCloseTo(first[0].transform[5], 2);
		} finally {
			await pdf.destroy();
		}
		expect(diagnostics.warnings).toMatchObject([{ code: 'empty-body-node' }]);
	},
);

it('rejects negative body margins', () => {
	expect(() => new Node({ marginTop: -1 })).toThrow(RangeError);
	expect(() => new Text('Text', { marginBottom: -1 })).toThrow(RangeError);
});

it('measures a custom Typst box before letting its margins participate in body flow', async () => {
	class EmptyNativeBox extends typst.LayoutNode {
		protected async content() {
			return '#block(height: 0pt)[]';
		}
	}
	const renderer = new Renderer();
	const column = new Column({ width: 200 });
	column.add(new Text('Before', { marginBottom: 16 }));
	column.add(
		new typst.CustomNode(
			() => new EmptyNativeBox({ marginTop: 140, marginBottom: 160 }),
		),
	);
	column.add(new Text('After'));
	renderer.add(column);
	const { pdf, diagnostics } = await renderer.toArrayBuffer();
	assert(pdf, JSON.stringify(diagnostics.errors));
	const { items } = await firstPage(new Uint8Array(pdf));
	const before = items.find((item) => item.str === 'Before');
	const after = items.find((item) => item.str === 'After');
	assert(before && after);
	expect(before.transform[5] - after.transform[5]).toBeLessThan(40);
	expect(diagnostics.warnings).toMatchObject([
		{
			code: 'empty-body-node',
			message: 'Skipping zero-height body node (EmptyNativeBox).',
		},
	]);
});
