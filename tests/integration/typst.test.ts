import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { OPS } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { expect, it } from 'vitest';
import { Delta, Text } from '../../index.ts';
import { Renderer as JsPdfRenderer } from '../../jspdf.ts';
import * as typst from '../../typst.ts';
import { Renderer } from '../../typst.ts';
import { renderPdf } from '../render-pdf.ts';

import { firstPage } from './helpers.ts';

it('allows repeated Typst warmup without adding content to the first document', async () => {
	await Promise.all([typst.init(), typst.init()]);
	await typst.init();
	const renderer = new Renderer();
	renderer.add(new Text('Report'));
	const { pdf, metrics } = await renderer.toUint8Array();
	assert(pdf);
	expect((await firstPage(pdf)).text).toEqual(['Report']);
	expect(metrics.typstCompilerCalls).toBe(1);
	expect(metrics.typstCompilerMs).toBeGreaterThan(0);
	expect(metrics.typstExportMs).toBeGreaterThan(0);
	expect(
		(metrics.typstCompilerMs ?? 0) + (metrics.typstExportMs ?? 0),
	).toBeLessThanOrEqual(metrics.durationMs);
});

it.each(['jspdf', 'typst'])(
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
			const data = new Uint8Array(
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

it('renders Typst Delta with literal text, formatted runs, lists, links, and caller-provided images', async () => {
	const literal = '"\\" #panic("not code")';
	const delta = new Delta(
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
					insert: {
						image: new URL('../../images/logo.png', import.meta.url).href,
					},
					attributes: { width: '35px' },
				},
				{ insert: '\nDanach\n', attributes: { link: '/relative' } },
			],
		},
		{ lang: 'de', textAlign: 'justify' },
	);
	const data = new Uint8Array(await renderPdf(new Renderer().add(delta)));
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
