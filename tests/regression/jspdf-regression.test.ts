import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { inflateSync } from 'node:zlib';
import {
	getDocument,
	OPS,
	VerbosityLevel,
} from 'pdfjs-dist/legacy/build/pdf.mjs';
import { describe, expect, it, vi } from 'vitest';
import * as jspdf from '../../index.ts';
import { Column, Delta, Renderer, Text } from '../../index.ts';
import { pdfTestCases } from '../../playground/cases/index.ts';
import { renderPdf } from '../render-pdf.ts';
import { extractPdfSnapshot } from './extract-pdf-snapshot.ts';

const FIXED_NOW_ISO = '2026-01-01T00:00:00.000Z';
const FIXED_NOW = new Date(FIXED_NOW_ISO);

function firstPageCommands(pdf: ArrayBuffer) {
	const bytes = Buffer.from(pdf);
	const stream = /\/Length (\d+)\s+\/Filter \/FlateDecode\s*>>\nstream\n/.exec(
		bytes.toString('latin1'),
	);
	assert(stream, 'Expected a compressed page stream');
	const start = stream.index + stream[0].length;
	return inflateSync(bytes.subarray(start, start + Number(stream[1]))).toString(
		'latin1',
	);
}

describe('PDF regression', () => {
	for (const testCase of pdfTestCases) {
		it(`${testCase.name} should match snapshot`, async () => {
			const renderer = new Renderer({
				marginBottom: 24,
				marginLeft: 24,
				marginRight: 24,
				marginTop: 0,
				backgroundColor: [255, 255, 255],
			});

			await testCase.build(jspdf, renderer, {
				now: FIXED_NOW,
				nowIso: FIXED_NOW_ISO,
				deterministic: true,
			});

			const pdfBuffer = await renderPdf(renderer);
			const snapshot = await extractPdfSnapshot(pdfBuffer);

			expect(snapshot).toMatchSnapshot();
		});
	}
});

describe('Renderer regression', () => {
	it('rebuilds pages on repeated output and includes later additions', async () => {
		const renderer = new Renderer({ size: 'a5' });
		renderer.addNode(new Text(renderer, 'First'));
		renderer.addPage(() => new Text(renderer, 'Second'), {
			size: 'a4 landscape',
		});
		const snapshot = async () => extractPdfSnapshot(await renderPdf(renderer));
		const first = await snapshot();
		expect(first.pageCount).toBe(2);
		expect(await snapshot()).toEqual(first);

		renderer.addNode(new Text(renderer, 'Third'));
		const next = await snapshot();
		expect(next.pages.slice(0, 2)).toEqual(first.pages);
		expect(
			next.pages.map((page) => page.items.map((item) => item.text)),
		).toEqual([['First'], ['Second'], ['Third']]);
	});

	it('rejects HTTP errors before registering a font', async () => {
		const renderer = new Renderer();
		const fetch = vi
			.spyOn(globalThis, 'fetch')
			.mockResolvedValue(new Response(null, { status: 503 }));
		try {
			await expect(
				renderer.addFont('/custom/missing.ttf', { fontFamily: 'Missing' }),
			).rejects.toThrow('/custom/missing.ttf (503)');
			expect(renderer.doc.getFontList()).not.toHaveProperty('Missing');
		} finally {
			fetch.mockRestore();
		}
	});

	it('justifies wrapped text to the padded box edge without stretching the last line', async () => {
		const text =
			'Lorem ipsum dolor sit amet, consectetur adipiscing elit. Sed do eiusmod tempor.';
		const marginLeft = 24;
		const width = 145;
		const padding = 8;
		async function lines(textAlign: 'left' | 'justify', content = text) {
			const renderer = new Renderer({ marginLeft: marginLeft });
			renderer.addNode(
				new Text(renderer, content, {
					width,
					paddingLeft: padding,
					paddingRight: padding,
					fontSize: 11,
					textAlign,
				}),
			);
			const {
				pages: [{ items }],
			} = await extractPdfSnapshot(await renderPdf(renderer));
			const byBaseline = new Map<number, typeof items>();
			for (const item of items) {
				if (!item.text.trim()) continue;
				const line = byBaseline.get(item.y);
				if (line) line.push(item);
				else byBaseline.set(item.y, [item]);
			}
			return [...byBaseline].map(([y, line]) => ({
				y,
				text: line
					.map((item) => item.text.trim())
					.join(' ')
					.replace(/\s+/g, ' '),
				left: Math.min(...line.map((item) => item.x)),
				right: Math.max(...line.map((item) => item.x + item.width)),
			}));
		}
		const left = await lines('left');
		const justified = await lines('justify');
		const innerLeft = marginLeft + padding;
		const innerRight = marginLeft + width - padding;
		expect(left.map((line) => line.text).join(' ')).toBe(text);
		expect(justified.map((line) => line.text).join(' ')).toBe(text);
		expect(justified).toHaveLength(3);
		for (const [i, line] of justified.entries()) {
			expect(Math.abs(line.left - innerLeft)).toBeLessThan(0.2);
			if (i < justified.length - 1) {
				expect(Math.abs(line.right - innerRight)).toBeLessThan(0.8);
			} else {
				const [lastLine] = await lines('left', line.text);
				expect(line.right).toBeCloseTo(lastLine.right, 1);
				expect(line.right).toBeLessThan(innerRight - 10);
			}
		}
	});

	it.each(['left', 'justify'] as const)(
		'hyphenates a styled %s-aligned word using the document language across pages',
		async (textAlign) => {
			async function render(language: string) {
				const renderer = new Renderer({
					language,
					size: [140, 70],
					marginTop: 20,
					marginBottom: 20,
					marginLeft: 24,
					marginRight: 24,
				});
				renderer.addNode(
					new Delta(
						renderer,
						[
							{ insert: 'Klima', attributes: { bold: true } },
							{ insert: 'wandelanpassung', attributes: { italic: true } },
						],
						{
							width: 65,
							fontFamily: 'courier',
							fontSize: 12,
							textAlign,
						},
					),
				);
				return extractPdfSnapshot(await renderPdf(renderer));
			}
			const german = await render('de-DE');
			expect(
				german.pages.map(({ items }) => items.map(({ text }) => text)),
			).toEqual([['Klima', 'wan-', 'delanpas-'], ['sung']]);
			const [, withHyphen, continuation] = german.pages[0].items;
			expect(withHyphen.x).toBeCloseTo(24 + 5 * 12 * 0.6, 1);
			expect(withHyphen.width).toBeCloseTo(4 * 12 * 0.6, 1);
			expect(continuation.x + continuation.width).toBeLessThanOrEqual(24 + 65);
			expect(german.pages[1].items[0].height).toBe(12);
			const withoutDictionary = await render('und');
			expect(withoutDictionary.pages[0].items[1].text).toBe('wand');
		},
	);

	it('keeps a single line fixed while leading still controls wrapped lines', async () => {
		async function positions(leading: number) {
			const renderer = new Renderer();
			renderer.doc.setLineHeightFactor(leading);
			renderer.addNode(
				new Text(renderer, 'ALLGEMEINER TEIL', {
					width: 200,
					fontSize: 9,
					fontWeight: 'bold',
					paddingTop: 5,
					paddingBottom: 5,
					backgroundColor: '#406fa0',
				}),
			);
			renderer.addNode(
				new Text(renderer, 'WrapOne WrapTwo', { width: 58, fontSize: 12 }),
			);
			renderer.addNode(
				new Text(renderer, 'ROTATED', {
					width: 36,
					minHeight: 110,
					paddingLeft: 4,
					paddingRight: 4,
					paddingTop: 6,
					paddingBottom: 6,
					fontSize: 10,
					textAlign: 'center',
					writingMode: 'sideways-lr',
				}),
			);
			const {
				pages: [{ items }],
			} = await extractPdfSnapshot(await renderPdf(renderer));
			return ['ALLGEMEINER TEIL', 'WrapOne', 'WrapTwo', 'ROTATED'].map(
				(text) => {
					const item = items.find((item) => item.text === text);
					assert(item, `Missing text: ${text}`);
					return item;
				},
			);
		}
		const [one, first, second, rotated] = await positions(1.15);
		const [
			oneWithLeading,
			firstWithLeading,
			secondWithLeading,
			rotatedWithLeading,
		] = await positions(1.6);
		expect(oneWithLeading.y).toBe(one.y);
		// A factor below Source Sans 3's 1.424 em box cannot shorten the advance.
		expect(first.y - second.y).toBeCloseTo(17.09, 1);
		expect(firstWithLeading.y - secondWithLeading.y).toBeCloseTo(19.2, 1);
		expect(rotatedWithLeading.x).toBe(rotated.x);
		// Only the gap in the two-line box grows; the label stays put within its own box.
		expect(rotated.y - rotatedWithLeading.y).toBeCloseTo(2.1, 1);
	});

	it('renders Delta colors and falls back to the configured text or link color', async () => {
		const renderer = new Renderer();
		const delta = new Delta(
			renderer,
			{
				ops: [
					{ insert: 'Short hex\n', attributes: { color: ' #aB3 ' } },
					{ insert: 'Full hex\n', attributes: { color: '#003399' } },
					{ insert: 'RGB tuple\n', attributes: { color: [255, 0, 51] } },
					{ insert: 'RGBA tuple\n', attributes: { color: [0, 255, 102, 0.5] } },
					{ insert: 'Body fallback\n', attributes: { color: 'red' } },
					{
						insert: 'Link fallback\n',
						attributes: { color: [255, NaN, 0], link: 'https://example.com' },
					},
				],
			},
			{ color: '#663300', linkStyle: { color: '#3300CC' } },
		);
		renderer.addNode(delta);

		const task = getDocument({
			data: new Uint8Array(await renderPdf(renderer)),
			useWorkerFetch: false,
			standardFontDataUrl:
				path.resolve('node_modules/pdfjs-dist/standard_fonts') + path.sep,
			verbosity: VerbosityLevel.ERRORS,
		});
		try {
			const page = await (await task.promise).getPage(1);
			const { fnArray, argsArray } = await page.getOperatorList();
			const colors: string[] = [];
			let fill: string | undefined;
			for (const [index, op] of fnArray.entries()) {
				if (op === OPS.setFillRGBColor) fill = argsArray[index][0];
				if (op === OPS.showText) {
					assert(fill);
					colors.push(fill);
				}
			}
			expect(colors).toEqual([
				'#aabb33',
				'#003399',
				'#ff0033',
				'#00ff66',
				'#663300',
				'#3300cc',
			]);
		} finally {
			await task.destroy();
		}
	});

	it.each([
		['AVAVAV', 4002],
		['AVAVAV ', 4280],
	])(
		'positions bold text after the full WinAnsi advance of "%s"',
		async (normal, advance) => {
			const renderer = new Renderer();
			renderer.addNode(
				new Delta(
					renderer,
					[{ insert: normal }, { insert: 'Fett', attributes: { bold: true } }],
					{ fontFamily: 'helvetica', fontSize: 18, width: 510 },
				),
			);
			const pdf = await renderPdf(renderer);
			expect(Buffer.from(pdf).includes('/FontFile2')).toBe(false);
			const {
				pages: [{ items }],
			} = await extractPdfSnapshot(pdf);
			const first = items.find(({ text }) => text.trim() === 'AVAVAV');
			const bold = items.find(({ text }) => text.trim() === 'Fett');
			assert(first);
			assert(bold);
			expect(bold.y).toBe(first.y);
			// Helvetica advances: A and V are 667 units each; space is 278.
			expect(
				Math.abs(bold.x - first.x - (first.height * advance) / 1000),
			).toBeLessThan(0.15);
		},
	);

	it('justifies wrapped rich text without stretching across a style change', async () => {
		const renderer = new Renderer({ marginLeft: 24 });
		const width = 140;
		renderer.addNode(
			new Delta(
				renderer,
				[
					{ insert: 'Ein Bei' },
					{ insert: 'Spiel', attributes: { bold: true } },
					{
						insert: ' guter Text',
						attributes: { link: 'https://example.com' },
					},
					{ insert: '\nNeue Zeile\n' },
				],
				{ width, fontFamily: 'courier', fontSize: 12, textAlign: 'justify' },
			),
		);
		const {
			pages: [{ items }],
		} = await extractPdfSnapshot(await renderPdf(renderer));
		const [bold, lastWord, finalLine, manualStart] = [
			'Spiel',
			'guter',
			'Text',
			'Neue',
		].map((text) => {
			const item = items.find(
				(item) =>
					item.text.trim() === text ||
					(text === 'Neue' && item.text.startsWith('Neue ')),
			);
			assert(item, `Missing text: ${text}`);
			return item;
		});
		expect(bold.x).toBeCloseTo(79.6, 1);
		expect(lastWord.x + lastWord.width).toBeCloseTo(24 + width, 1);
		expect(finalLine.x).toBe(24);
		expect(finalLine.width).toBeCloseTo(28.8, 1);
		const manualLine = items.filter(
			(item) => item.y === manualStart.y && item.text,
		);
		expect(manualLine.map(({ text }) => text).join('')).toBe('Neue Zeile');
		expect(
			Math.max(...manualLine.map(({ x, width }) => x + width)) - manualStart.x,
		).toBeCloseTo(72, 1);
	});

	it.each([' ', '  '])(
		'justifies narrow lines without a spacing cap for gap "%s" and still wraps long words',
		async (gap) => {
			const renderer = new Renderer({ marginLeft: 24 });
			renderer.addNode(
				new Delta(
					renderer,
					[{ insert: `A${gap}B dunkel\nDokumentgestaltung\n` }],
					{
						width: 60,
						fontFamily: 'courier',
						fontSize: 12,
						textAlign: 'justify',
					},
				),
			);
			const {
				pages: [{ items }],
			} = await extractPdfSnapshot(await renderPdf(renderer));
			const text = items.filter((item) => item.text.trim());
			const firstLine = text.filter((item) => item.y === text[0].y);
			expect(firstLine.map((item) => item.text.trim())).toEqual(['A', 'B']);
			// Two 7.2 pt glyphs leave a 45.6 pt gap in a 60 pt column.
			expect(firstLine[0].x).toBe(24);
			expect(firstLine[1].x).toBeCloseTo(76.8, 1);
			expect(text.slice(2).map((item) => item.text.trim())).toEqual([
				'dunkel',
				'Dokument',
				'gestaltu',
				'ng',
			]);
			for (const item of text) {
				expect(item.x + item.width).toBeLessThanOrEqual(84);
			}
		},
	);

	it('keeps wrapped link hitboxes aligned with justified text', async () => {
		const renderer = new Renderer({ marginLeft: 24 });
		const url = 'https://example.com/report';
		renderer.addNode(
			new Delta(
				renderer,
				[
					{ insert: 'Hin ' },
					{ insert: 'guter Rat heute geht', attributes: { link: url } },
					{ insert: ' zu\n' },
				],
				{
					width: 100,
					fontFamily: 'courier',
					fontSize: 12,
					textAlign: 'justify',
				},
			),
		);
		const task = getDocument({
			data: new Uint8Array(await renderPdf(renderer)),
			verbosity: VerbosityLevel.ERRORS,
			useWorkerFetch: false,
			standardFontDataUrl:
				path.resolve('node_modules/pdfjs-dist/standard_fonts') + path.sep,
		});
		try {
			const page = await (await task.promise).getPage(1);
			const links = (await page.getAnnotations()).sort(
				(a, b) => b.rect[1] - a.rect[1],
			);
			expect(links.map((link) => link.url)).toEqual([url, url]);
			const [first, second] = links.map((link) => link.rect);
			expect(first[0]).toBeCloseTo(24 + 4 * 7.2 + 3.2, 1);
			expect(first[2]).toBeCloseTo(124, 1);
			expect(second[0]).toBeCloseTo(24, 1);
			expect(second[2]).toBeCloseTo(24 + 10 * 7.2, 1);
			expect(first[1]).toBeCloseTo(second[3], 1);
		} finally {
			await task.destroy();
		}
	});

	it('keeps a paragraph justified across a page break without stretching its last line', async () => {
		const renderer = new Renderer({
			marginTop: 0,
			marginBottom: 24,
			marginLeft: 24,
		});
		const expected = Array.from(
			{ length: 65 },
			(_, index) => `${String(index).padStart(2, '0')} vier sechs`,
		);
		renderer.addNode(
			new Delta(renderer, [{ insert: `${expected.join(' ')} Ende\n` }], {
				width: 100,
				fontFamily: 'courier',
				fontSize: 12,
				textAlign: 'justify',
			}),
		);
		const { pageCount, pages } = await extractPdfSnapshot(
			await renderPdf(renderer),
		);
		expect(pageCount).toBe(2);
		const lines = pages.flatMap(({ items }) => {
			const rows = new Map<number, typeof items>();
			for (const item of items) {
				if (!item.text.trim()) continue;
				const row = rows.get(item.y);
				if (row) row.push(item);
				else rows.set(item.y, [item]);
			}
			return [...rows.values()].map((row) => ({
				text: row.map((item) => item.text.trim()).join(' '),
				right: Math.max(...row.map((item) => item.x + item.width)),
			}));
		});
		expect(lines.map((line) => line.text)).toEqual([...expected, 'Ende']);
		for (const line of lines.slice(0, -1))
			expect(line.right).toBeCloseTo(124, 1);
		expect(lines.at(-1)?.right).toBeCloseTo(24 + 4 * 7.2, 1);
	});

	it.each([
		{ name: 'Source Sans 3', fontSize: 12, stroke: 0.6, offset: 0.6 },
		{
			name: 'Source Sans 3 at double size',
			fontSize: 24,
			stroke: 1.2,
			offset: 1.2,
		},
		{
			name: 'Helvetica',
			fontFamily: 'helvetica',
			fontSize: 11,
			stroke: 0.55,
			offset: 0.825,
		},
		{
			name: 'custom thickness',
			fontFamily: 'helvetica',
			fontSize: 11,
			textDecorationThickness: 2,
			stroke: 2,
			offset: 0.825,
		},
		{
			name: 'missing metrics',
			fontSize: 12,
			missingMetrics: true,
			stroke: 0.6,
			offset: 1.2,
		},
	])(
		'positions the underline top edge relative to the baseline: $name',
		async ({
			fontFamily,
			fontSize,
			textDecorationThickness,
			missingMetrics,
			stroke: expectedStroke,
			offset,
		}) => {
			const renderer = new Renderer({ marginLeft: 24 });
			if (missingMetrics) {
				await renderer.prepareDefaultFont();
				renderer.doc.setFont('Source Sans 3', 'normal');
				renderer.doc.getFont().metadata.post.underlineThickness = 0;
			}
			renderer.addNode(
				new Delta(
					renderer,
					[
						{ insert: 'Groß\n' },
						{
							insert: 'Reference',
							attributes: { link: 'https://example.com/report' },
						},
					],
					{
						width: 240,
						fontFamily,
						fontSize,
						textDecorationThickness,
						lineHeight: 1.8,
					},
				),
			);
			const pdf = await renderPdf(renderer);
			const raw = firstPageCommands(pdf);
			const {
				pages: [{ items }],
			} = await extractPdfSnapshot(pdf);
			const link = items.find((item) => item.text === 'Reference');
			assert(link);
			const strokes = [
				...raw.matchAll(
					/^([\d.]+) w\n([\d.]+) ([\d.]+) m\n([\d.]+) ([\d.]+) l\nS$/gm,
				),
			];
			expect(strokes).toHaveLength(1);
			const [, stroke, left, y, right, endY] = strokes[0].map(Number);
			expect(left).toBeCloseTo(link.x, 0);
			expect(right).toBeCloseTo(link.x + link.width, 0);
			expect(endY).toBe(y);
			expect(stroke).toBeCloseTo(expectedStroke, 2);
			expect(link.y - y - stroke / 2).toBeCloseTo(offset, 1);
		},
	);

	it('leaves a gap across adjacent descender characters without moving the text', async () => {
		const renderer = new Renderer({ marginLeft: 24 });
		const text = 'aaa jpy aa';
		renderer.addNode(
			new Delta(renderer, [{ insert: text, attributes: { underline: true } }], {
				fontFamily: 'courier',
				fontSize: 12,
				width: 200,
			}),
		);
		const pdf = await renderPdf(renderer);
		const raw = firstPageCommands(pdf);
		const {
			pages: [{ items }],
		} = await extractPdfSnapshot(pdf);
		expect(items.map((item) => item.text).join('')).toBe(text);
		expect(new Set(items.map((item) => item.y)).size).toBe(1);
		const strokes = [
			...raw.matchAll(/^([\d.]+) [\d.]+ m\n([\d.]+) [\d.]+ l\nS$/gm),
		];
		expect(strokes).toHaveLength(2);
		// Courier advances 0.6 em per character, including spaces.
		for (const [i, [start, end]] of [
			[0, 4],
			[7, 10],
		].entries()) {
			expect(Number(strokes[i][1])).toBeCloseTo(24 + start * 7.2, 1);
			expect(Number(strokes[i][2])).toBeCloseTo(24 + end * 7.2, 1);
		}
	});

	it('does not embed a bundled font in a WinAnsi-only PDF when using a standard font', async () => {
		const renderer = new Renderer();
		renderer.addNode(
			new Delta(
				renderer,
				[{ insert: 'München – 24 °C, m², m³, µm und €.\n' }],
				{ fontFamily: 'helvetica' },
			),
		);
		const raw = Buffer.from(await renderPdf(renderer)).toString('latin1');
		expect(raw).toContain('/Encoding /WinAnsiEncoding');
		expect(raw).not.toContain('/FontFile2');
	});

	it('embeds Source Sans 3 by default', async () => {
		const renderer = new Renderer();
		renderer.addNode(
			new Delta(renderer, [{ insert: 'München – 24 °C, m², m³, µm und €.\n' }]),
		);
		const raw = Buffer.from(await renderPdf(renderer)).toString('latin1');
		expect(raw).toContain('/BaseFont /Source#20Sans#203');
		expect(raw).toContain('/FontFile2');
	});

	it.each([undefined, 'TestFallback'])(
		'preserves text, links and wrapping with fallback override %s',
		async (fallbackFont) => {
			const renderer = new Renderer();
			if (fallbackFont) {
				for (const [style, name] of [
					['normal', 'DejaVuSans.ttf'],
					['bolditalic', 'DejaVuSans-BoldOblique.ttf'],
				]) {
					const file = readFileSync(
						new URL(`../fixtures/${name}`, import.meta.url),
					);
					renderer.doc.addFileToVFS(name, file.toBase64());
					renderer.doc.addFont(name, fallbackFont, style);
				}
			}
			const url = 'https://example.com/report';
			const control = 'München – °C m² m³ µ €';
			const symbols = 'CH₄ 10⁴ ΔT μm → ≤ − ≈ ✓ Łódź Česko';
			renderer.addNode(
				new Delta(
					renderer,
					{
						ops: [
							{ insert: `${control}\n` },
							{
								insert: 'CO₂-Test',
								attributes: { bold: true, italic: true, link: url },
							},
							{ insert: '\nCafe' },
							{ insert: '\u0301', attributes: { bold: true } },
							{ insert: ' ☀️ 👩‍💻 東京 Ende\n' },
							...(!fallbackFont ? [{ insert: `${symbols}\n` }] : []),
						],
					},
					{ width: 240, fontFamily: 'helvetica', fallbackFont },
				),
			);
			// A 12 pt line fits one of these graphemes, but not two. The
			// combining mark, VS and ZWJ sequence must never wrap separately.
			renderer.addNode(
				new Delta(
					renderer,
					{ ops: [{ insert: 'Ae\u0301👩‍💻☀️B\n' }] },
					{
						width: 12,
						fontFamily: 'helvetica',
						fallbackFont,
					},
				),
			);
			for (const width of [42, 48]) {
				renderer.addNode(
					new Delta(
						renderer,
						{ ops: [{ insert: 'A CO₂-X\n' }] },
						{
							width,
							fontFamily: 'helvetica',
							fallbackFont,
						},
					),
				);
			}

			const pdf = await renderPdf(renderer);
			const raw = Buffer.from(pdf).toString('latin1');
			expect(raw).toMatch(
				/\/BaseFont \/Helvetica\s+\/Subtype \/Type1\s+\/Encoding \/WinAnsiEncoding/,
			);
			expect(raw).toContain('/BaseFont /Helvetica-BoldOblique');
			expect(raw).toContain('/FontFile2');
			expect(raw).toContain(
				`/BaseFont /${fallbackFont ?? 'Source#20Sans#203'}`,
			);
			if (fallbackFont)
				expect(raw).not.toContain('/BaseFont /Source#20Sans#203');
			expect(firstPageCommands(pdf)).toMatch(/\bm\n[^\n]+ l\nS\n/);
			const task = getDocument({
				data: new Uint8Array(pdf),
				verbosity: VerbosityLevel.ERRORS,
				useWorkerFetch: false,
				standardFontDataUrl:
					path.resolve('node_modules/pdfjs-dist/standard_fonts') + path.sep,
			});
			try {
				const page = await (await task.promise).getPage(1);
				const lines = new Map<number, { text: string; fonts: string[] }>();
				for (const item of (
					await page.getTextContent({ disableNormalization: true })
				).items) {
					if (!('str' in item) || !item.str) continue;
					const y = Math.round(item.transform[5]);
					const line = lines.get(y) ?? { text: '', fonts: [] };
					line.text += item.str;
					line.fonts.push(item.fontName);
					lines.set(y, line);
				}
				const rows = [...lines.values()];
				const rep = fallbackFont ? '\uFFFD' : '?';
				expect(rows.map((row) => row.text.trimEnd())).toEqual([
					control,
					'CO₂-Test',
					`Cafe\u0301 ${rep} ${rep} ${rep}${rep} Ende`,
					...(!fallbackFont ? [symbols] : []),
					'A',
					'e\u0301',
					rep,
					rep,
					'B',
					'A',
					'CO₂-X',
					'A CO₂-X',
				]);
				expect(new Set(rows[0].fonts).size).toBe(1);
				expect(rows[1].fonts).toHaveLength(3);
				expect(rows[1].fonts[0]).toBe(rows[1].fonts[2]);
				expect(rows[1].fonts[1]).not.toBe(rows[1].fonts[0]);
				const [link] = await page.getAnnotations();
				expect(link.url).toBe(url);
				expect(link.rect[2] - link.rect[0]).toBeGreaterThan(40);
			} finally {
				await task.destroy();
			}
		},
	);

	it.each(['short', 'oversized', 'multipage'])(
		'paginates %s Delta content without hanging or losing content',
		async (kind) => {
			// Isolate pagination: a synchronous infinite loop cannot be stopped by a
			// Vitest test timeout. Assert the PDF, not the number of split attempts.
			const labels = Array.from(
				{ length: 173 },
				(_, index) => `Line ${String(index + 1).padStart(3, '0')}`,
			);
			const ops =
				kind === 'oversized'
					? [
							{
								insert: { image: path.resolve('images/logo.png') },
								attributes: { width: 100, height: 1000 },
							},
						]
					: [
							{
								insert:
									kind === 'multipage'
										? `${labels.join('\n')}\n`
										: 'Next page\n',
							},
						];
			const result = spawnSync(
				process.execPath,
				[
					'--input-type=module',
					'--eval',
					`
			import { Renderer, Node, Delta } from './index.ts';
			const renderer = new Renderer({ marginTop: 0, marginBottom: 24 });
			if (${kind !== 'multipage'}) renderer.addNode(new Node(renderer, { minHeight: "287mm" }));
			renderer.addNode(new Delta(renderer, { ops: ${JSON.stringify(ops)} }, { width: 200, paddingTop: 8, paddingBottom: 8 }));
			const { pdf, diagnostics } = await renderer.toArrayBuffer();
			process.stdout.write(pdf ? new Uint8Array(pdf).toBase64() : JSON.stringify(diagnostics.errors));
		`,
				],
				{ encoding: 'utf8', timeout: 5000 },
			);

			expect(result.error, result.stderr).toBeUndefined();
			expect(result.status, result.stderr).toBe(0);
			if (kind === 'oversized') {
				expect(JSON.parse(result.stdout)).toMatchObject([
					{ code: 'vertical-overflow' },
				]);
				return;
			}
			const bytes = Buffer.from(result.stdout, 'base64');
			const snapshot = await extractPdfSnapshot(Uint8Array.from(bytes).buffer);
			expect(snapshot.pageCount).toBe(kind === 'multipage' ? 4 : 2);
			expect(
				snapshot.pages.flatMap((page) => page.items.map((item) => item.text)),
			).toEqual(kind === 'multipage' ? labels : ['Next page']);
			if (kind === 'short') expect(snapshot.pages[0].items).toEqual([]);
			for (const page of snapshot.pages) {
				for (const item of page.items) {
					expect(item.y).toBeGreaterThan(24);
					expect(item.y + item.height).toBeLessThan(page.height);
				}
			}
		},
	);

	it.each([false, true])(
		'keeps wrapped Delta headings with the next content (nested=%s)',
		async (nested) => {
			const renderer = new Renderer({ marginTop: 0, marginBottom: 24 });
			const lead = Array.from({ length: 53 }, (_, i) => `Lead ${i + 1}`);
			const tail = Array.from({ length: 55 }, (_, i) => `Body ${i + 1}`);
			const node = new Delta(
				renderer,
				[
					{ insert: `${lead.join('\n')}\nHeading first Heading last` },
					{ insert: '\n', attributes: { header: 1 } },
					{ insert: 'Subheading' },
					{ insert: '\n', attributes: { header: 2 } },
					{ insert: `\n${tail.join('\n')}\n` },
				],
				{ width: 100, fontFamily: 'courier', fontSize: 12 },
			);
			renderer.addNode(
				nested
					? new Column(renderer, { breakInside: 'auto', width: 100 }).addNode(
							node,
						)
					: node,
			);

			const { pages } = await extractPdfSnapshot(await renderPdf(renderer));
			const text = pages.map(({ items }) => {
				const lines = new Map<number, string>();
				for (const { y, text } of items)
					lines.set(y, (lines.get(y) ?? '') + text);
				return [...lines.values()].map((line) => line.trim()).filter(Boolean);
			});
			expect(text[0]).toEqual(lead);
			const firstBody = text[1].indexOf(tail[0]);
			expect(firstBody).toBeGreaterThan(2);
			expect(text[1].slice(0, firstBody).join('').replace(/\s/g, '')).toBe(
				'HeadingfirstHeadinglastSubheading',
			);
			expect([...text[1].slice(firstBody), ...text.slice(2).flat()]).toEqual(
				tail,
			);
		},
	);
});
