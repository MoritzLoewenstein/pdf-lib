import assert from 'node:assert/strict';
import { expect, it } from 'vitest';
import {
	Cell,
	Column,
	Delta,
	Grid,
	H2,
	Node,
	OrderedList,
	Page,
	Paragraph,
	Row,
	Table,
	Text,
	UnorderedList,
} from '../../index.ts';
import * as jspdf from '../../jspdf.ts';
import { Renderer as JsPdfRenderer } from '../../jspdf.ts';
import { Renderer } from '../../typst.ts';
import { deltaToTypst, renderTypst } from '../../typst-util.ts';
import { extractPdfSnapshot } from '../regression/extract-pdf-snapshot.ts';
import { renderPdf } from '../render-pdf.ts';

import { firstPage, testEngines } from './helpers.ts';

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
