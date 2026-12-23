import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { OPS } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { expect, it } from 'vitest';
import {
	Delta,
	type DeltaOperation,
	type HeadingStyle,
	Paragraph,
	Text,
	type TextSettings,
} from '../../index.ts';
import * as jspdf from '../../jspdf.ts';
import { Renderer as JsPdfRenderer } from '../../jspdf.ts';
import * as typst from '../../typst.ts';
import { Renderer } from '../../typst.ts';
import {
	createTypstRenderer,
	deltaToTypst,
	renderTypst,
} from '../../typst-util.ts';
import { renderPdf } from '../render-pdf.ts';

import { firstPage, openPdf, pdfStrokes, testEngines } from './helpers.ts';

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
			await readFile(new URL('../fixtures/DejaVuSans.ttf', import.meta.url)),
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

it('preserves native Typst underline metrics for a custom font', async () => {
	const font = 'DejaVu Sans';
	const fontSize = 20;
	const render = await createTypstRenderer({
		fonts: [
			await readFile(new URL('../fixtures/DejaVuSans.ttf', import.meta.url)),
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
			const task = openPdf(new Uint8Array(await renderPdf(renderer)));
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
