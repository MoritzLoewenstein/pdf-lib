import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { OPS } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { expect, it } from 'vitest';
import { Delta, Text } from '../../index.ts';
import { Renderer as JsPdfRenderer } from '../../jspdf.ts';
import * as typst from '../../typst.ts';
import { Renderer } from '../../typst.ts';
import { deltaToTypst, renderTypst } from '../../typst-util.ts';
import { renderPdf } from '../render-pdf.ts';

import { firstPage } from './helpers.ts';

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

it.each(['jspdf', 'typst', 'typst-util'])(
	'aligns capped Delta images and their links inside asymmetric margins in %s',
	async (backend) => {
		const png = await readFile(
			new URL('../../images/fold.png', import.meta.url),
		);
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
				new URL('../../images/logo.png', import.meta.url),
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
