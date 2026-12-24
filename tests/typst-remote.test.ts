import { readFile } from 'node:fs/promises';
import { expect, it, vi } from 'vitest';
import * as local from '../index.ts';
import { typstFontInfo } from '../shared/font-face.ts';
import { type BundledStyles, createCompiler } from '../typst/compiler.ts';
import type { ImageSizeCall, LabelCall, Width } from '../typst/computations.ts';
import { Renderer as LocalRenderer } from '../typst.ts';
import * as remote from '../typst-remote.ts';
import { extractPdfSnapshot } from './regression/extract-pdf-snapshot.ts';
import { renderPdf } from './render-pdf.ts';

async function readUpload(renderer: remote.Renderer) {
	const request = new Request('https://example.org/compile', {
		method: 'POST',
		body: await renderer.toFormData(),
	});
	const form = await request.formData();
	const manifest: {
		version: number;
		resources: Record<string, string>;
		fonts: ({ url: string } | { upload: number })[];
		fontPreset: remote.FontPreset;
		styles: BundledStyles;
	} = JSON.parse(String(form.get('manifest')));
	function file(part: FormDataEntryValue | null) {
		if (!(part instanceof File)) throw new Error('Expected multipart file');
		return part;
	}
	const files: Record<string, Uint8Array> = {};
	for (const [path, value] of form)
		if (path.startsWith('assets/')) files[path] = await file(value).bytes();
	const computations: Record<`m${number}`, LabelCall> &
		Record<`assets/${string}`, ImageSizeCall> = JSON.parse(
		await file(form.get('computations.json')).text(),
	);
	return {
		...manifest,
		registrations: manifest.fonts,
		files,
		computations,
		fonts: await Promise.all(
			form.getAll('font').map((part) => file(part).bytes()),
		),
		source: await file(form.get('main.typ')).text(),
	};
}

// Exercise the emitted references against the existing compiler independently
// of the native worker. These fixtures don't require language-specific wrapping.
async function compileUpload(upload: Awaited<ReturnType<typeof readUpload>>) {
	const compiler = await createCompiler(upload, upload.styles);
	const computed: Record<string, { width: number; height: number }[]> = {};
	function resolve(w: Width): number {
		if (typeof w === 'number') return w;
		if ('ref' in w) return computed[w.ref][w.index][w.field];
		if ('min' in w) return Math.min(...w.min.map(resolve));
		return w.sub.map(resolve).reduce((a, b) => a - b);
	}
	for (const [id, call] of Object.entries(upload.computations)) {
		if (call.op === 'image_size') {
			computed[id] = [remote.rasterInfo(upload.files[call.args.path])];
			continue;
		}
		const { labels, size, bold, italic, width, leading } = call.args;
		const limit = width === undefined ? undefined : resolve(width);
		computed[id] = [
			...compiler
				.measureLabels(new Set(labels), size, bold, italic, limit, leading)
				.values(),
		];
	}
	const fonts = upload.fonts.map(
		(bytes) => typstFontInfo(bytes)[0].typstFamily,
	);
	return compiler.compile(upload.source, {
		files: {
			...upload.files,
			'computed.json': JSON.stringify({ ...computed, fonts }),
		},
	});
}

it('rejects remote Direct page and contents factories without calling them', async () => {
	const renderer: remote.Renderer = new remote.Renderer({ direct: true });
	const page = vi.fn(() => new remote.Text('Unexpected'));
	expect(() => renderer.addPage(page)).toThrow(/page node/);
	expect(page).not.toHaveBeenCalled();
	const contents = vi.fn(() => null);
	renderer.add(new remote.TableOfContents(contents), new remote.H1('Intro'));
	await expect(renderer.toFormData()).rejects.toThrow(
		/TableOfContents settings/,
	);
	expect(contents).not.toHaveBeenCalled();
});

it('sends literal text and padded boxes without source or computations', async () => {
	const renderer = new remote.Renderer({ direct: true });
	const literal = '#panic("literal") [a] \\ β';
	renderer.add(new remote.Text(literal, { fontStyle: 'italic' }));
	const form = await renderer.toFormData();
	expect([...form.keys()].sort()).toEqual(['document.json', 'manifest']);
	expect(JSON.parse(String(form.get('manifest'))).styles).toBe('italic');
	const file = form.get('document.json') as File;
	expect(JSON.parse(await file.text()).sections[0].body).toMatchObject([
		{
			body: {
				text: { paragraphs: [{ runs: [{ text: literal, italic: true }] }] },
			},
		},
	]);
	renderer.add(new remote.Text('boxed', { padding: 4 }));
	const mixed = await renderer.toFormData();
	expect([...mixed.keys()].sort()).toEqual(['document.json', 'manifest']);
	const document = JSON.parse(
		await (mixed.get('document.json') as File).text(),
	);
	expect(document.sections[0].body[1].inset).toEqual([4, 4, 4, 4]);
});

it('exports unmeasured row constraints and rejects invalid geometry before upload', async () => {
	const renderer = new remote.Renderer({ direct: true });
	renderer.add(
		new remote.Row(
			[
				new remote.Text('Name'),
				new remote.Text('Value', { flex: 2, maxWidth: '70%', lineClamp: 2 }),
			],
			{ gap: 6 },
		),
	);
	const form = await renderer.toFormData();
	expect([...form.keys()].sort()).toEqual(['document.json', 'manifest']);
	const document = JSON.parse(await (form.get('document.json') as File).text());
	const row = document.sections[0].body[0];
	expect(row).toMatchObject({
		columnGap: 6,
		body: {
			row: [
				{ width: 'fit' },
				{ grow: 2, maxWidth: { percent: 0.7 }, limit: { lines: { clamp: 2 } } },
			],
		},
	});
	expect(row.body.row[1].limit.lines).not.toHaveProperty('cap');
	renderer.add(new remote.Text('Invalid', { width: -8 }));
	await expect(renderer.toFormData()).rejects.toThrow(/width.*nonnegative/);
});

it('preserves trimmed baselines and normal overrides for bundled labels', async () => {
	const options = {
		textBoxTrim: 'trim-both',
		textBoxEdge: 'cap alphabetic',
		fontSize: 25,
		margin: 0,
	} as const;
	const renderer = new remote.Renderer(options).add(
		new remote.Text('FIRST'),
		new remote.Text('SECOND', { textBox: 'normal' }),
		new remote.Text('THIRD', { textBoxTrim: 'trim-start' }),
		new remote.Text('FOURTH', { textBoxEdge: 'text' }),
		new remote.Text('BOLD\nITALIC', {
			fontWeight: 'bold',
			fontStyle: 'italic',
			textBoxEdge: 'ex alphabetic',
			lineHeight: 1,
		}),
		new remote.Grid(
			[new remote.Cell(new remote.Text('GRID'), { padding: 0 })],
			{ gridTemplateColumns: [150], cell: { borderWidth: 0 } },
		),
	);
	const [pdf] = await compileUpload(await readUpload(renderer));
	const { pages } = await extractPdfSnapshot(pdf.slice().buffer);
	const [first, second, third, fourth, bold, italic, grid] =
		pages[0].items.filter((item) => item.text.trim());
	expect(first.y - second.y).toBeCloseTo(25.3, 2);
	expect(second.y - third.y).toBeCloseTo(26.2, 2);
	expect(third.y - fourth.y).toBeCloseTo(35.3, 2);
	expect(fourth.y - bold.y).toBeCloseTo(22.4, 2);
	expect(bold.y - italic.y).toBeCloseTo(25, 2);
	expect(italic.y - grid.y).toBeCloseTo(16.5, 2);
});

it('shares wrapping measurements across line heights for capped vertical flex', async () => {
	const text = 'Wide text that wraps at its cap';
	const settings = {
		flexGrow: 1,
		maxWidth: 82,
		fontStyle: 'italic',
		lineHeight: 1.8,
	} as const;
	const trimmed = { ...settings, textBox: 'trim-start ex alphabetic' } as const;
	const tight = {
		...settings,
		lineHeight: 1,
		textBox: 'trim-both text',
	} as const;
	const column = { width: 220, height: 280 };
	const here = new LocalRenderer().add(
		new local.Column(
			[
				new local.Text(text, settings),
				new local.Text(text, trimmed),
				new local.Text(text, tight),
			],
			column,
		),
	);
	const there = new remote.Renderer().add(
		new remote.Column(
			[
				new remote.Text(text, settings),
				new remote.Text(text, trimmed),
				new remote.Text(text, tight),
			],
			column,
		),
	);
	const upload = await readUpload(there);
	expect(Object.keys(upload.computations)).toEqual(['m0', 'm1']);
	expect(upload.computations.m0).toMatchObject({
		op: 'measure_labels',
		args: { labels: [text], italic: true },
	});
	expect(upload.computations.m1.args.width).toEqual({
		min: [82, { ref: 'm0', index: 0, field: 'width' }],
	});
	expect(upload.source).toContain('pdf-lib-computed.m1.at(0).height');
	const [pdf] = await compileUpload(upload);
	expect(await extractPdfSnapshot(pdf.slice().buffer)).toEqual(
		await extractPdfSnapshot(await renderPdf(here)),
	);
});

it('measures wrapped text at the width left by an intrinsic sibling, gap and padding', async () => {
	const text = 'This child wraps inside the remaining track. '.repeat(3);
	const column = {
		flex: 1,
		height: 220,
		padding: 4,
		alignItems: 'stretch',
	} as const;
	const row = { width: 220, gap: 7 };
	const here = new LocalRenderer().add(
		new local.Row(
			[
				new local.Text('Invoice #'),
				new local.Column(
					[new local.Text(text), new local.Text('bottom', { flex: 1 })],
					column,
				),
			],
			row,
		),
	);
	const there = new remote.Renderer().add(
		new remote.Row(
			[
				new remote.Text('Invoice #'),
				new remote.Column(
					[new remote.Text(text), new remote.Text('bottom', { flex: 1 })],
					column,
				),
			],
			row,
		),
	);
	const upload = await readUpload(there);
	expect(upload.computations.m0.args.labels).toEqual(['Invoice #']);
	expect(upload.computations.m1.args.labels).toEqual([text, 'bottom']);
	expect(JSON.stringify(upload.computations.m1.args.width)).toContain(
		'"ref":"m0"',
	);
	const [pdf] = await compileUpload(upload);
	expect(await extractPdfSnapshot(pdf.slice().buffer)).toEqual(
		await extractPdfSnapshot(await renderPdf(here)),
	);
});

it('allocates padded vertical flex rows using the label height at its wrapping width', async () => {
	const here = new LocalRenderer();
	const there = new remote.Renderer();
	const column = { width: 170, height: 190, padding: 8, gap: 5 };
	const label = { flex: 1, padding: 6, alignItems: 'center' } as const;
	for (const text of [
		'Short',
		'A station name that spans several lines at this width',
	]) {
		here.add(
			new local.Column(
				[
					new local.Row([new local.Text(text)], label),
					new local.Text('Reviewed', { flex: 2 }),
				],
				column,
			),
		);
		there.add(
			new remote.Column(
				[
					new remote.Row([new remote.Text(text)], label),
					new remote.Text('Reviewed', { flex: 2 }),
				],
				column,
			),
		);
	}
	const upload = await readUpload(there);
	expect(upload.computations.m0.args.width).toBe(142);
	expect(upload.source).not.toContain('measure(item');
	expect(upload.source).not.toContain('#layout(size =>');
	const [pdf] = await compileUpload(upload);
	expect(await extractPdfSnapshot(pdf.slice().buffer)).toEqual(
		await extractPdfSnapshot(await renderPdf(here)),
	);
});

it('shares nested rows with an uncapped grower between unequal intrinsic siblings', async () => {
	const here = new LocalRenderer();
	const there = new remote.Renderer();
	const row = { width: 290, gap: 7 };
	const body = 'A longer description that wraps in the remaining space.';
	const labels = ['A', 'Longer label', 'Third', 'D'];
	here.add(
		new local.Column(
			labels.map(
				(text, i) =>
					new local.Row(
						[
							new local.Text(text),
							new local.Text(body, { flex: 1 }),
							new local.Text(String(i)),
						],
						row,
					),
			),
		),
	);
	there.add(
		new remote.Column(
			labels.map(
				(text, i) =>
					new remote.Row(
						[
							new remote.Text(text),
							new remote.Text(body, { flex: 1 }),
							new remote.Text(String(i)),
						],
						row,
					),
			),
		),
	);
	const upload = await readUpload(there);
	expect(upload.source).not.toContain('pdf-lib-lines(');
	expect(upload.source).toContain('#let pdf-lib-layout-');
	const [pdf] = await compileUpload(upload);
	expect(await extractPdfSnapshot(pdf.slice().buffer)).toEqual(
		await extractPdfSnapshot(await renderPdf(here)),
	);
});

it('keeps page fields and unsupported typography in Typst', async () => {
	const upload = await readUpload(
		new remote.Renderer({ lang: 'de' }).setFooter(
			new remote.Row([
				new remote.Text('Uhrzeit'),
				new remote.Text(remote.Ref.page()),
			]),
		),
	);
	expect(upload.computations).toEqual({});
	expect(upload.source).not.toContain('computed.json');
	expect(upload.source).toContain('measure(');
});

it('computes intrinsic backgrounds once per asset without client probes', async () => {
	const fetch = vi.fn(async () => {
		throw Error('unexpected fetch');
	});
	const backgroundImage = remote.keyFile('logo.png');
	const renderer = new remote.Renderer({
		backgroundImage,
		fetch,
		delegateResources: true,
		lang: 'de',
	});
	for (const backgroundSize of [
		'cover',
		'contain',
		'auto 10%',
		'50% auto',
	] as const)
		renderer.add(new remote.Text('Logo', { backgroundImage, backgroundSize }));
	renderer.add(
		new remote.Text('URL', { backgroundImage: 'https://example.org/logo.png' }),
		new remote.Text('Fixed', {
			backgroundImage: remote.keyFile('fixed.png'),
			backgroundSize: '100% 100%',
		}),
		new remote.Table(
			[
				new remote.Cell('Auto', { backgroundImage, backgroundSize: 'cover' }),
				new remote.Cell('Centered', {
					backgroundImage,
					backgroundSize: 'cover',
					backgroundPosition: 'center',
					backgroundRepeat: 'no-repeat',
				}),
				new remote.Cell('Fixed', { backgroundImage }),
			],
			{
				gridTemplateColumns: '1fr',
				gridTemplateRows: ['auto', 'auto', 50],
				backgroundImage,
			},
		),
	);
	const upload = await readUpload(renderer);
	expect(fetch).not.toHaveBeenCalled();
	expect(Object.keys(upload.computations)).toHaveLength(2);
	for (const [path, url] of Object.entries(upload.resources)) {
		const call = upload.computations[path as `assets/${string}`];
		if (url === 'key-file:fixed.png') expect(call).toBeUndefined();
		else expect(call).toEqual({ op: 'image_size', args: { path } });
		upload.files[path] = await readFile('images/logo.png');
	}
	const [, pages] = await compileUpload(upload);
	expect(pages).toBe(1);
});

it('uses supplied image info and key files without probing the network', async () => {
	const fetch = vi.fn(async () => {
		throw Error('unexpected fetch');
	});
	const r = new remote.Renderer({ fetch, delegateResources: true });
	const info = remote.rasterInfo(await readFile('images/logo.png'));
	r.addFont(remote.keyFile('body.ttf'));
	r.add(
		new remote.Image(remote.keyFile('logo.png'), {
			width: 152,
			height: 'auto',
			info,
		}),
		new remote.Image('https://example.org/logo.png', {
			width: 152,
			height: 'auto',
			info,
		}),
	);
	const job = await readUpload(r);
	expect(fetch).not.toHaveBeenCalled();
	expect(job.registrations).toEqual([{ url: 'key-file:body.ttf' }]);
	expect(Object.values(job.resources)).toContain('key-file:logo.png');
	expect(job.source).toContain('height: 24pt');
	expect(() => remote.keyFile('../logo')).toThrow();
});

it('delegates fixed artwork and ordered fonts without a browser fetch', async () => {
	const origin = 'https://cdn.example.org';
	const url = `${origin}/variable.ttf`;
	const fetch = vi.fn(async () => {
		throw Error('unexpected request');
	});
	const r = new remote.Renderer({
		delegateResources: true,
		fetch,
		fontPreset: 'none',
	});
	expect(r.addFont(url)).toBeUndefined();
	r.addFont(url);
	r.addFont(await readFile('tests/fixtures/DejaVuSerif-Bold.ttf'), {
		fontFamily: 'Heading',
	});
	const logo = new remote.Image(`${origin}/logo.png`, {
		width: 100,
		height: 20,
	});
	r.add(
		new remote.Text('Default'),
		new remote.Paragraph('Title', { fontFamily: 'Heading' }),
		logo,
		logo,
	);
	const upload = await readUpload(r);
	expect(fetch).not.toHaveBeenCalled();
	expect(upload.registrations).toEqual([{ url }, { upload: 0 }]);
	expect(upload.resources).toEqual({ 'assets/image-0': `${origin}/logo.png` });
	expect(upload.files).toEqual({});
	expect(upload.computations).toEqual({});
	expect(upload.source).not.toContain(origin);
	expect(upload.source).toContain('pdf-lib-computed.fonts.at(0)');
	expect(upload.source).toContain('pdf-lib-computed.fonts.at(1)');
	expect((await readUpload(r)).resources).toEqual(upload.resources);
});

it('ranges delegated images for intrinsic sizing and leaves authorization to the server', async () => {
	const origin = 'https://cdn.example.org';
	const png = await readFile('images/logo.png');
	const fetch = vi.fn(async (_url: string, init?: RequestInit) =>
		init
			? new Response(png.subarray(0, 4096), { status: 206 })
			: new Response(png),
	);
	const renderer = new remote.Renderer({ fetch, delegateResources: true });
	const settings = { width: 120, height: 'auto' } as const;
	const image = new remote.Image(`${origin}/photo.png`, settings);
	const other = 'https://other.example.org/logo.png';
	renderer.add(
		image,
		image,
		new remote.Image(other, { width: 120, height: 20 }),
	);
	const upload = await readUpload(renderer);
	expect(fetch.mock.calls).toHaveLength(1);
	expect(fetch.mock.calls).toContainEqual([
		`${origin}/photo.png`,
		{ headers: { Range: 'bytes=0-4095' } },
	]);
	expect(Object.values(upload.resources).sort()).toEqual([
		`${origin}/photo.png`,
		other,
	]);
	expect(upload.files).toEqual({});
	expect(upload).not.toHaveProperty('resourceOrigins');
});

it('shares ranged lookups without ever uploading a partial image', async () => {
	const url = 'https://example.org/logo.png';
	const png = await readFile('images/logo.png');
	const fetch = vi.fn(async (_url: string, init?: RequestInit) =>
		init
			? new Response(png.subarray(0, 4096), { status: 206 })
			: new Response(png),
	);
	const renderer = new remote.Renderer({ fetch });
	const probe = () => renderer.getImageDimensions(url, { byteRange: true });
	const size = { width: 1216, height: 192 };
	expect(await Promise.all([probe(), probe()])).toEqual([size, size]);
	expect(fetch.mock.calls).toEqual([
		[url, { headers: { Range: 'bytes=0-4095' } }],
	]);
	renderer.add(new remote.Image(url, { width: 100, height: 'auto' }));
	const upload = await readUpload(renderer);
	expect(Buffer.from(upload.files['assets/image-0'])).toEqual(png);
	expect(await probe()).toEqual(size);
	expect(fetch.mock.calls.slice(1)).toEqual([[url]]);
});

it.each([200, 206, 416])(
	'reuses a complete response or falls back after an incomplete probe (%i)',
	async (status) => {
		const url = 'https://example.org/photo.jpg';
		// EXIF 6 followed by a large comment before the 400 x 300 frame.
		const jpeg = Buffer.concat([
			Buffer.from(
				'ffd8ffe100224578696600004d4d002a00000008000101120003000000010006000000000000fffe1002',
				'hex',
			),
			Buffer.alloc(4096),
			Buffer.from('ffc0000b08012c019001011100', 'hex'),
		]);
		const fetch = vi.fn(async (_url: string, init?: RequestInit) =>
			init && status !== 200
				? new Response(jpeg.subarray(0, 4096), { status })
				: new Response(jpeg),
		);
		const renderer = new remote.Renderer({ fetch });
		const expected = { width: 300, height: 400 };
		expect(await renderer.getImageDimensions(url, { byteRange: true })).toEqual(
			expected,
		);
		expect(await renderer.getImageDimensions(url)).toEqual(expected);
		expect(fetch).toHaveBeenCalledTimes(status === 200 ? 1 : 2);
	},
);

it('compiles a single multipart upload with only referenced artwork and custom fonts', async () => {
	const png = await readFile('images/logo.png');
	const font = await readFile('tests/fixtures/DejaVuSerif-Bold.ttf');
	const fetch = vi.fn(async () => new Response(png));
	const renderer = new remote.Renderer({ fetch, fontPreset: 'latin-cyrillic' });
	await renderer.addFont(font, { fontFamily: 'Heading' });
	await renderer.getImageDimensions('https://example.org/unused.png');
	const image = new remote.Image('https://example.org/logo.png', {
		width: 50,
		height: 20,
	});
	renderer.add(new remote.H1('Cover', { fontFamily: 'Heading' }), image, image);
	renderer.setFooter(
		new remote.Text([remote.Ref.page(), '/', remote.Ref.pages()]),
		{ firstPage: new remote.Text('First') },
	);
	renderer.addPage(() => new remote.Text(`Width: ${renderer.contentWidth}`), {
		size: [400, 300],
	});
	const upload = await readUpload(renderer);
	expect(fetch).toHaveBeenCalledTimes(2);
	expect(Object.keys(upload.files)).toHaveLength(1);
	expect(upload.fonts).toHaveLength(1);
	expect(upload).toMatchObject({
		version: 2,
		fontPreset: 'latin-cyrillic',
		styles: 'normal',
	});
	expect(Buffer.from(upload.fonts[0])).toEqual(font);
	const [pdf, count, warnings] = await compileUpload(upload);
	expect(warnings).toEqual([]);
	expect(count).toBe(2);
	const { pages } = await extractPdfSnapshot(pdf.slice().buffer);
	expect(
		pages.map((page) => page.items.map((item) => item.text).join('')),
	).toEqual(['CoverFirst', 'Width: 3282/2']);
});

it('matches local text placement for intrinsic tracks, wrapping, contents and native page fields', async () => {
	const options = {
		lang: 'en',
		title: 'Report',
		pdfStandard: 'ua-1',
	} as const;
	const here = new LocalRenderer(options);
	const there = new remote.Renderer(options);
	const { Ref } = remote;
	const numbers = [Ref.page(), ' / ', Ref.pages()];
	here
		.setFooter(new local.Text(numbers))
		.add(
			new local.TableOfContents(),
			new local.PageBreak(),
			new local.H1('Report'),
		);
	there
		.setFooter(new remote.Text(numbers))
		.add(
			new remote.TableOfContents(),
			new remote.PageBreak(),
			new remote.H1('Report'),
		);
	const row = { width: 300, gap: 8 };
	const body = 'This text wraps in the remaining space. '.repeat(4);
	for (const label of ['ID', 'Customer reference number']) {
		here.add(
			new local.Row(
				[new local.Text(label), new local.Paragraph(body, { flex: 1 })],
				row,
			),
		);
		there.add(
			new remote.Row(
				[new remote.Text(label), new remote.Paragraph(body, { flex: 1 })],
				row,
			),
		);
	}
	const upload = await readUpload(there);
	const [pdf] = await compileUpload(upload);
	expect(await extractPdfSnapshot(pdf.slice().buffer)).toEqual(
		await extractPdfSnapshot(await renderPdf(here)),
	);
});

it.each([0, 72])(
	'aligns or splits stretched wrapped cells after %i points',
	async (height) => {
		const options = { size: [240, 150], margin: 10 } as const;
		const row = { width: 220, gap: [10, 8], flexWrap: 'wrap' } as const;
		const here = new LocalRenderer(options);
		const there = new remote.Renderer(options);
		if (height) {
			here.add(new local.Node({ height }));
			there.add(new remote.Node({ height }));
		}
		const cards = ['Left', 'Right', 'A\nB\nC\nD'];
		const end = { alignContent: 'end', width: 100 } as const;
		here.add(
			new local.Row(
				[
					...cards.map(
						(text) => new local.Column([new local.Text(text)], { width: 100 }),
					),
					new local.Text('End', end),
				],
				row,
			),
		);
		there.add(
			new remote.Row(
				[
					...cards.map(
						(text) =>
							new remote.Column([new remote.Text(text)], { width: 100 }),
					),
					new remote.Text('End', end),
				],
				row,
			),
		);
		const [pdf] = await compileUpload(await readUpload(there));
		expect(await extractPdfSnapshot(pdf.slice().buffer)).toEqual(
			await extractPdfSnapshot(await renderPdf(here)),
		);
	},
);

it('packs measured labels and redistributes capped widths before laying out nested flex', async () => {
	const here = new LocalRenderer();
	const there = new remote.Renderer();
	const row = {
		width: 360,
		gap: 6,
		rowGap: 11,
		flexWrap: 'wrap',
		minHeight: 150,
	} as const;
	const badge = { width: 'fit-content', padding: 3 } as const;
	const cap = { flex: 3, flexBasis: 40, maxWidth: '20%' } as const;
	const nested = {
		flex: 1,
		flexBasis: '35%',
		alignItems: 'stretch',
		padding: 4,
		height: 80,
	} as const;
	const last = { flex: 1, flexBasis: 210 };
	for (const label of ['ID', 'Customer reference number']) {
		here.add(
			new local.Row(
				[
					new local.Column([new local.Text(label)], badge),
					new local.Text('cap', cap),
					new local.Column(
						[
							new local.Row([
								new local.Text('X'),
								new local.Text('Y', { flex: 1 }),
								new local.Text('Z', { flex: 2 }),
							]),
							new local.Text('base', { flex: 1 }),
							new local.Text('end'),
						],
						nested,
					),
					new local.Text('next', last),
					new local.Text('tail'),
				],
				row,
			),
		);
		there.add(
			new remote.Row(
				[
					new remote.Column([new remote.Text(label)], badge),
					new remote.Text('cap', cap),
					new remote.Column(
						[
							new remote.Row([
								new remote.Text('X'),
								new remote.Text('Y', { flex: 1 }),
								new remote.Text('Z', { flex: 2 }),
							]),
							new remote.Text('base', { flex: 1 }),
							new remote.Text('end'),
						],
						nested,
					),
					new remote.Text('next', last),
					new remote.Text('tail'),
				],
				row,
			),
		);
	}
	const upload = await readUpload(there);
	const [pdf, , warnings] = await compileUpload(upload);
	expect(warnings).toEqual([]);
	expect(await extractPdfSnapshot(pdf.slice().buffer)).toEqual(
		await extractPdfSnapshot(await renderPdf(here)),
	);
});

it('preserves cell arguments and capped tracks across repeated and wrapped layouts', async () => {
	const here = new LocalRenderer();
	const there = new remote.Renderer();
	const labels = ['same', 'same', 'short', 'a longer label', 'last', 'end'];
	const grid = { gridTemplateColumns: [150, 150] };
	const row = { width: 250, gap: 5, flexWrap: 'wrap' } as const;
	const tracks = [
		{ flex: 2, flexBasis: 60, maxWidth: 80 },
		{ flex: 1, flexBasis: 80 },
		{ flex: 1, flexBasis: 140 },
	];
	here.add(
		new local.Grid(
			labels.map((label) => new local.Cell(new local.Text(label))),
			grid,
		),
		new local.Row(
			tracks.map((s, i) => new local.Text(String(i), s)),
			row,
		),
	);
	there.add(
		new remote.Grid(
			labels.map((label) => new remote.Cell(new remote.Text(label))),
			grid,
		),
		new remote.Row(
			tracks.map((s, i) => new remote.Text(String(i), s)),
			row,
		),
	);
	const upload = await readUpload(there);
	expect(upload.source).not.toContain('pdf-lib-lines(');
	const [pdf] = await compileUpload(upload);
	expect(await extractPdfSnapshot(pdf.slice().buffer)).toEqual(
		await extractPdfSnapshot(await renderPdf(here)),
	);
});

it('sizes grid tracks from fitted labels and lets a wrapped cell expand its row', async () => {
	const here = new LocalRenderer();
	const there = new remote.Renderer();
	const grid = { gridTemplateColumns: [132, 165], gap: 7 };
	const row = { width: 'fit-content', gap: 4 } as const;
	const card = { padding: 6, gap: 3 };
	const bar = { width: '70%', height: 6, backgroundColor: '#006357' } as const;
	const labels = [
		'A',
		'B',
		'Long enough to wrap across several lines in this narrow cell',
		'C',
		'A',
		'D',
	];
	// Both A labels share a width probe, but the second sets its row's height.
	const sizes = labels.map(
		(_, i): remote.TextSettings => ({ fontSize: i % 2 ? 19 : 11 }),
	);
	sizes[4] = { fontSize: 11, lineHeight: 5, textBox: 'trim-start cap text' };
	here.add(
		new local.Grid(
			labels.map(
				(label, i) =>
					new local.Cell(
						new local.Column(
							[
								new local.Row([new local.Text(label, sizes[i])], row),
								new local.Row(
									[
										new local.Text('Plot'),
										new local.Text(String(i), { fontWeight: 'bold' }),
									],
									row,
								),
								new local.Node(bar),
							],
							card,
						),
					),
			),
			grid,
		),
		new local.Text('After grid'),
	);
	there.add(
		new remote.Grid(
			labels.map(
				(label, i) =>
					new remote.Cell(
						new remote.Column(
							[
								new remote.Row([new remote.Text(label, sizes[i])], row),
								new remote.Row(
									[
										new remote.Text('Plot'),
										new remote.Text(String(i), { fontWeight: 'bold' }),
									],
									row,
								),
								new remote.Node(bar),
							],
							card,
						),
					),
			),
			grid,
		),
		new remote.Text('After grid'),
	);
	const upload = await readUpload(there);
	expect(upload.source).toContain('rows: (pdf-lib-track(');
	expect(upload.source).not.toContain('pdf-lib-row(');
	const [pdf, , warnings] = await compileUpload(upload);
	expect(warnings).toEqual([]);
	expect(await extractPdfSnapshot(pdf.slice().buffer)).toEqual(
		await extractPdfSnapshot(await renderPdf(here)),
	);
});

it('fails the standalone compile when a growing item has no inner width', async () => {
	const renderer = new remote.Renderer().add(
		new remote.Row(
			[
				new remote.Text('Fixed', { width: 90 }),
				new remote.Text('X', { flex: 1, padding: 5 }),
			],
			{ width: 100 },
		),
	);
	const upload = await readUpload(renderer);
	const compiler = await createCompiler(upload, upload.styles);
	await expect(compiler.compile(upload.source)).rejects.toThrow(
		'No width remains for flex item 2',
	);
});

it('rejects a callback hidden in settings before running it', async () => {
	const callback = vi.fn(() => 'unexpected');
	const link = new local.Link(callback, { href: '#title' });
	const settings: Pick<local.TextSettings, 'href'> = link.settings;
	const renderer = new remote.Renderer().add(new remote.Text('copy', settings));
	await expect(renderer.toFormData()).rejects.toThrow('Ref.pageLink');
	expect(callback).not.toHaveBeenCalled();
});

it('leaves reserved height checks to the standalone compile', async () => {
	const renderer = new remote.Renderer().setHeader(
		new remote.Text('Too tall'),
		{ height: 2 },
	);
	const upload = await readUpload(renderer);
	await expect(compileUpload(upload)).rejects.toThrow(
		'Header exceeds reserved height',
	);
});

it('paginates wrapped table rows with asymmetric padding and repeating headers', async () => {
	const options = { size: [240, 180], margin: 10 } as const;
	const table = { gridTemplateColumns: [70, 150], headerRows: 1 };
	const long = 'Continue along the river and turn left at the station';
	const entries = Array.from({ length: 10 }, (_, i) => [
		i ? `Stop ${i}` : 'Stop',
		i % 2 ? long : 'Route',
	]).flat();
	const padding = (i: number) =>
		i % 2 ? { paddingBottom: 8 } : { paddingTop: 11 };
	const here = new LocalRenderer(options).add(
		new local.Table(
			entries.map((text, i) => new local.Cell(text, padding(i))),
			table,
		),
	);
	const there = new remote.Renderer(options).add(
		new remote.Table(
			entries.map((text, i) => new remote.Cell(text, padding(i))),
			table,
		),
	);
	const upload = await readUpload(there);
	expect(upload.computations.m1.args.labels).toEqual(['Route', long]);
	const [pdf] = await compileUpload(upload);
	const snapshot = await extractPdfSnapshot(pdf.slice().buffer);
	expect(snapshot.pageCount).toBeGreaterThan(1);
	expect(snapshot).toEqual(await extractPdfSnapshot(await renderPdf(here)));
});

it('keeps unmeasured rows unbreakable next to measured table rows', async () => {
	const options = { size: [240, 128], margin: 10 } as const;
	const table = { gridTemplateColumns: [70, 150] };
	const entries = [
		'A',
		'First',
		'B',
		'Second',
		'C',
		'Third',
		'D',
		'One\nTwo\nThree',
		'E',
		'Last',
	];
	const here = new LocalRenderer(options).add(
		new local.Table(
			entries.map((text) => new local.Cell(text)),
			table,
		),
	);
	const there = new remote.Renderer(options).add(
		new remote.Table(
			entries.map((text) => new remote.Cell(text)),
			table,
		),
	);
	const upload = await readUpload(there);
	expect(upload.source).toContain('cell("D")');
	const [pdf] = await compileUpload(upload);
	expect(await extractPdfSnapshot(pdf.slice().buffer)).toEqual(
		await extractPdfSnapshot(await renderPdf(here)),
	);
});

it('checks fixed grid tracks at the actual cell width after an automatic row', async () => {
	const renderer = new remote.Renderer().add(
		new remote.Grid(
			[
				new remote.Cell('First'),
				new remote.Cell('Column'),
				new remote.Cell('Fits'),
				new remote.Cell('Wrapped text needs several lines'),
			],
			{ gridTemplateColumns: [140, 65], gridTemplateRows: ['auto', 30] },
		),
	);
	const upload = await readUpload(renderer);
	// Each side has 4pt padding and a 0.5pt border.
	expect(upload.computations.m0.args.width).toBe(131);
	expect(upload.computations.m1.args.width).toBe(56);
	await expect(compileUpload(upload)).rejects.toThrow(
		'grid row 2, cell 2 exceeds track height',
	);
});
