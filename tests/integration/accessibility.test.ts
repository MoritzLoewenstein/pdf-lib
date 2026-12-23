import { readFile } from 'node:fs/promises';
import { getDocument, OPS } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { expect, it } from 'vitest';
import { Delta, H1, H2, Image, Text } from '../../index.ts';
import * as jspdf from '../../jspdf.ts';
import { Renderer as JsPdfRenderer } from '../../jspdf.ts';
import * as typst from '../../typst.ts';
import { Renderer } from '../../typst.ts';
import { deltaToTypst, renderTypst } from '../../typst-util.ts';
import { renderPdf } from '../render-pdf.ts';

import { firstPage } from './helpers.ts';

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
	const source = new URL('../../images/logo.png', import.meta.url).href;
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
	const source = new URL('../../images/logo.png', import.meta.url).href;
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

it('writes optional image alt text to the tagged PDF without a visible caption', async () => {
	const renderer = new Renderer();
	const source = new URL('../../images/logo.png', import.meta.url).href;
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
		const source = new URL('../../images/logo.png', import.meta.url);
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
