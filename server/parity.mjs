import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import * as local from '../dist/index.js';
import { Renderer } from '../dist/typst.js';
import * as remote from '../dist/typst-remote.js';

// Compare observable pages, not PDF timestamps, object numbers or compression.
async function snapshot(bytes) {
	const task = getDocument({ data: new Uint8Array(bytes) });
	try {
		const doc = await task.promise;
		const pages = [];
		for (let n = 1; n <= doc.numPages; n++) {
			const page = await doc.getPage(n);
			const viewport = page.getViewport({ scale: 1 });
			const surface = doc.canvasFactory.create(
				Math.ceil(viewport.width),
				Math.ceil(viewport.height),
			);
			await page.render({ canvas: surface.canvas, viewport }).promise;
			const links = [];
			for (const { url, dest, rect } of await page.getAnnotations()) {
				links.push([
					url,
					Array.isArray(dest)
						? [await doc.getPageIndex(dest[0]), ...dest.slice(1)]
						: dest,
					rect,
				]);
			}
			const text = (await page.getTextContent()).items
				.filter((item) => item.str?.trim())
				.map((item) => [
					item.str,
					...item.transform.map((value) => value.toFixed(2)),
				]);
			pages.push({
				size: [viewport.width, viewport.height],
				text,
				links,
				pixels: createHash('sha256')
					.update(surface.canvas.data())
					.digest('hex'),
			});
			doc.canvasFactory.destroy(surface);
		}
		return pages;
	} finally {
		await task.destroy();
	}
}

export async function checkParity(render) {
	const font = await readFile('tests/fixtures/DejaVuSans.ttf');
	const options = { size: [260, 300], margin: 12 };
	const cases = {
		'rotated text wraps against the fixed height'(r, { Text }) {
			r.add(
				new Text('A GUIDE TO PRINTED PAGE SIZES', {
					width: 40,
					height: 140,
					padding: '6pt 4pt 12pt 4pt',
					fontSize: 9,
					fontWeight: 'bold',
					textAlign: 'center',
					writingMode: 'sideways-lr',
				}),
			);
		},
		'wrapped rows and repeated headers'(r, { Table, Cell }) {
			const rows = Array.from({ length: 16 }, (_, i) => [
				new Cell(`Stop ${i}`),
				new Cell(
					i % 2
						? 'Walk along the river until you reach the old mill.'
						: 'Route',
				),
			]);
			r.add(
				new Table(rows.flat(), {
					gridTemplateColumns: [70, '1fr'],
					headerRows: 1,
				}),
			);
		},
		'dependent flex measurements'(r, { Column, Row, Text }) {
			r.add(
				new Row(
					[
						new Text('Invoice #'),
						new Column(
							[
								new Text(
									'This child wraps inside the remaining track. '.repeat(3),
								),
								new Text('bottom', { flex: 1 }),
							],
							{ flex: 1, height: 220, padding: 4, alignItems: 'stretch' },
						),
					],
					{ width: 220, gap: 7 },
				),
			);
		},
		'page references and contents'(
			r,
			{ Text, Ref, TableOfContents, PageBreak, H1 },
		) {
			r.setFooter(new Text([Ref.page(), ' / ', Ref.pages()]));
			r.add(
				new TableOfContents(),
				new PageBreak(),
				new H1('Report', { id: 'report' }),
				new Text('Details', { href: 'https://example.org/' }),
			);
		},
		'custom font and artwork': async (r, { Image, Text }) => {
			await r.addFont(font, { fontFamily: 'Report' });
			r.addPage(new Text('Introduction', { fontFamily: 'Report', height: 32 }));
			r.add(new Image('images/logo.png', { width: 100, height: 'auto' }));
		},
	};
	for (const [name, build] of Object.entries(cases)) {
		const here = new Renderer(options),
			there = new remote.Renderer(options);
		await build(here, local);
		await build(there, remote);
		const { pdf, diagnostics } = await here.toArrayBuffer();
		assert.ok(pdf, JSON.stringify(diagnostics.errors));
		const expected = await snapshot(pdf);
		const actual = await snapshot(await render(await there.toFormData(), 200));
		assert.deepEqual(actual, expected, name);
	}
	const lines = Array.from({ length: 16 }, (_, i) => `Line ${i}`).join('\n');
	const small = () => new remote.Renderer({ size: [240, 150], margin: 10 });
	const missing = small();
	missing.addFont(font);
	missing.add(new remote.Text('Missing', { fontFamily: 'Unregistered' }));
	const decorated = small();
	decorated.setFooter(new remote.Text('Footer', { height: 30 }));
	decorated.addPage(new remote.Node({ height: 115 }));
	for (const [doc, code] of [
		[decorated, 'vertical-overflow'],
		[small().addPage(new remote.Text(lines)), 'vertical-overflow'],
		[small().add(new remote.Text(lines, { height: 40 })), 'vertical-overflow'],
		[
			small().add(
				new remote.Table(
					[new remote.Cell('A'.repeat(45)), new remote.Cell('Other')],
					{ gridTemplateColumns: [60, 160] },
				),
			),
			'horizontal-overflow',
		],
		[missing, 'missing-font-family'],
	]) {
		const error = JSON.parse(await render(await doc.toFormData(), 422));
		assert.equal(error.code, code);
		assert.ok(error.message);
	}
	const invalid = await small().add(new remote.Text('Hello')).toFormData();
	invalid.set('main.typ', new Blob(['#panic("private detail")']), 'main.typ');
	const failure = await render(invalid, 422);
	assert.equal(JSON.parse(failure).code, 'invalid-document');
	assert.ok(!failure.includes('private detail'));
	console.log(
		'Verified native PDF page dimensions, text, links, pixels and render diagnostics.',
	);
}
