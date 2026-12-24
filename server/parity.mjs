import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import * as local from '../dist/index.js';
import { Renderer } from '../dist/typst.js';
import { Renderer as Direct } from '../dist/typst-direct.js';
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
	const flow = {
		size: [204, 147],
		margin: '10pt 20pt 14pt 17pt',
		backgroundColor: '#f5f5ff',
	};
	function buildFlow(renderer, { Column, Text, PageBreak }) {
		return renderer.add(
			new Column(
				[
					new Text('#panic("literal") [β]', {
						fontWeight: 'bold',
						color: '#3158ac',
						marginBottom: 5,
					}),
					new Text('Wrapping across several lines. '.repeat(12), {
						fontSize: 11,
						lineHeight: 1.6,
						marginTop: 3,
					}),
					new PageBreak(),
					new Text('Last\r\npage', { fontStyle: 'italic' }),
				],
				{ gap: 4 },
			),
		);
	}
	const expectedFlow = await buildFlow(
		new Renderer(flow),
		local,
	).toArrayBuffer();
	assert.ok(expectedFlow.pdf, JSON.stringify(expectedFlow.diagnostics));
	const expectedPages = await snapshot(expectedFlow.pdf);
	assert.ok(expectedPages.length > 2);
	const direct = { ...flow, direct: true };
	const here = await buildFlow(new Direct(flow), local).toArrayBuffer();
	assert.ok(here.pdf, JSON.stringify(here.diagnostics));
	assert.deepEqual(await snapshot(here.pdf), expectedPages, 'direct WASM flow');
	const form = await buildFlow(
		new remote.Renderer(direct),
		remote,
	).toFormData();
	assert.ok(form.has('document.json'));
	assert.deepEqual(
		await snapshot(await render(form, 200)),
		expectedPages,
		'direct worker flow',
	);
	form.set('document.json', new Blob(['#panic("private detail")']));
	assert.equal(JSON.parse(await render(form, 422)).code, 'invalid-document');
	const cases = {
		'shared tiles across unequal cells and wrapping labels'(
			r,
			{ Cell, Table },
		) {
			r.add(
				new Table(
					[
						new Cell('North'),
						new Cell('Access via the upper trail after rain'),
						new Cell('South'),
						new Cell('Entrance'),
					],
					{
						gridTemplateColumns: ['1fr', '2fr'],
						alignItems: 'end',
						gap: 7,
						cell: {
							backgroundImage: 'images/logo.png',
							backgroundSize: '17pt 12pt',
							borderWidth: 2,
						},
					},
				),
			);
		},
		'wrapped flex cells across a page break'(r, { Column, Row, Text, Node }) {
			r.add(
				new Node({ height: 218 }),
				new Row(
					[
						...['Left', 'Right', 'A\nB\nC\nD'].map(
							(label) => new Column([new Text(label)], { width: 100 }),
						),
						new Text('End', { width: 100, alignContent: 'end' }),
					],
					{ width: 220, gap: 10, flexWrap: 'wrap' },
				),
			);
		},
		'internal text link bounds'(r, { Text }) {
			r.add(
				new Text('Here', { href: '#there' }),
				new Text('There', { id: 'there' }),
			);
		},
		'nested column fragments'(r, { Column, Text, PageBreak }) {
			r.add(
				new Column(
					[
						new Text('Before'),
						new Column(
							[new Text('First'), new PageBreak(), new Text('Second')],
							{ padding: 3, backgroundColor: '#eee' },
						),
						new Text('After'),
					],
					{ gap: 4, padding: 5 },
				),
			);
		},
		'rich paragraphs, lists and clamping'(r, { Delta, OrderedList, Text }) {
			r.add(
				new Delta([
					{ insert: 'Bold ', attributes: { bold: true } },
					{ insert: 'and italic', attributes: { italic: true } },
					{ insert: '\nMore text\n' },
				]),
				new OrderedList(['alpha', 'beta']),
				new Text('A long descriptive text '.repeat(4), {
					width: 130,
					lineClamp: 2,
					textOverflow: 'ellipsis',
				}),
				new Text('The breathtaking afternoon ended with an orange sunset.', {
					width: 50.75,
					fontSize: 10,
					textAlign: 'justify',
					lineClamp: 3,
				}),
			);
		},
		'background and explicit sizes'(r, { Node, Text }) {
			r.addPage(
				new Node({
					width: 140,
					height: 72,
					backgroundImage: 'images/logo.png',
					backgroundSize: 'cover',
					backgroundRepeat: 'no-repeat',
				}),
			);
			r.addPage(new Text('Landscape'), { size: [300, 210] });
		},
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
		const wasm = new Direct(options);
		const worker = new remote.Renderer({ ...options, direct: true });
		await build(wasm, local);
		await build(worker, remote);
		const upload = await worker.toFormData();
		assert.ok(upload.has('document.json'), name);
		const result = await wasm.toArrayBuffer();
		assert.ok(result.pdf, JSON.stringify(result.diagnostics.errors));
		assert.deepEqual(
			await snapshot(result.pdf),
			expected,
			`direct WASM: ${name}`,
		);
		assert.deepEqual(
			await snapshot(await render(upload, 200)),
			expected,
			`direct worker: ${name}`,
		);
	}
	const dynamic = async (direct) => {
		const r = new Renderer({ ...options, direct });
		const measured = await r.measure(
			new local.Text('Measured text', { width: 'fit-content', padding: 3 }),
		);
		r.setFooter(
			({ pageNumber, totalPages }) =>
				new local.Text(`Footer ${pageNumber}/${totalPages}`),
		);
		r.add(
			new local.Link(({ pageNumber }) => `See ${pageNumber}`, {
				width: 100,
				href: '#end',
			}),
			new local.PageBreak(),
			new local.Text('Destination', { id: 'end' }),
		);
		const result = await r.toArrayBuffer();
		assert.ok(result.pdf, JSON.stringify(result.diagnostics.errors));
		return { measured, pages: await snapshot(result.pdf) };
	};
	const callback = await dynamic(true),
		reference = await dynamic(false);
	assert.deepEqual(callback.pages, reference.pages, 'JS callbacks');
	for (const key of ['width', 'height', 'totalHeight'])
		assert.ok(
			Math.abs(callback.measured[key] - reference.measured[key]) < 1e-6,
			key,
		);
	const lines = Array.from({ length: 16 }, (_, i) => `Line ${i}`).join('\n');
	const small = (direct = false) =>
		new remote.Renderer({ size: [240, 150], margin: 10, direct });
	const missing = small();
	missing.addFont(font);
	missing.add(new remote.Text('Missing', { fontFamily: 'Unregistered' }));
	const decorated = small();
	decorated.setFooter(new remote.Text('Footer', { height: 30 }));
	decorated.addPage(new remote.Node({ height: 115 }));
	for (const [doc, code] of [
		[small(true).addPage(new remote.Text(lines)), 'vertical-overflow'],
		[
			small(true).add(new remote.Text(lines, { height: 40 })),
			'vertical-overflow',
		],
		[
			small(true).add(
				new remote.Table(
					[new remote.Cell('A'.repeat(45)), new remote.Cell('Other')],
					{ gridTemplateColumns: [60, 160] },
				),
			),
			'horizontal-overflow',
		],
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
