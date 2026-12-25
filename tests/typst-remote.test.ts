import { readFile } from 'node:fs/promises';
import { expect, it, vi } from 'vitest';
import { type BundledStyles, withDirectCompiler } from '../typst/compiler.ts';
import * as remote from '../typst-remote.ts';
import { extractPdfSnapshot } from './regression/extract-pdf-snapshot.ts';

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
	return {
		...manifest,
		registrations: manifest.fonts,
		files,
		fonts: await Promise.all(
			form.getAll('font').map((part) => file(part).bytes()),
		),
		document: await file(form.get('document.json')).text(),
	};
}

// Render the actual native document with WASM. Delegated assets are supplied by
// individual tests; delegated font registration is checked at the payload boundary.
async function compileUpload(upload: Awaited<ReturnType<typeof readUpload>>) {
	return withDirectCompiler(
		upload.fontPreset,
		upload.styles,
		undefined,
		upload.fonts,
		(compiler) =>
			compiler.render(upload.document, Object.entries(upload.files)),
	);
}

it('sends literal text and padded boxes as a native document', async () => {
	const renderer = new remote.Renderer();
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
	const [pdf] = await compileUpload(await readUpload(renderer));
	const { pages } = await extractPdfSnapshot(pdf.slice().buffer);
	expect(pages[0].items.map((item) => item.text).join('')).toBe(
		`${literal}boxed`,
	);
});

it('exports unmeasured row constraints and rejects invalid geometry before upload', async () => {
	const renderer = new remote.Renderer();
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
	const renderer = new remote.Renderer({
		textBoxTrim: 'trim-both',
		textBoxEdge: 'cap alphabetic',
		fontSize: 25,
		margin: 0,
	}).add(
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

it('preserves wrapping caps, line heights and text edges in vertical flex', async () => {
	const settings = {
		flexGrow: 1,
		maxWidth: 82,
		fontStyle: 'italic',
		lineHeight: 1.8,
	} as const;
	const text = 'Wide text that wraps at its cap';
	const renderer = new remote.Renderer().add(
		new remote.Column(
			[
				new remote.Text(text, settings),
				new remote.Text(text, {
					...settings,
					textBox: 'trim-start ex alphabetic',
				}),
				new remote.Text(text, {
					...settings,
					lineHeight: 1,
					textBox: 'trim-both text',
				}),
			],
			{ width: 220, height: 280 },
		),
	);
	const upload = await readUpload(renderer);
	const column = JSON.parse(upload.document).sections[0].body[0];
	expect(column).toMatchObject({ width: { fixed: 220 }, height: 280 });
	for (const child of column.body.column) {
		expect(child).toMatchObject({
			grow: 1,
			maxWidth: { fixed: 82 },
			body: { text: { paragraphs: [{ runs: [{ text, italic: true }] }] } },
		});
	}
	expect(
		column.body.column.map(
			(child: { body: { text: { factor: number } } }) => child.body.text.factor,
		),
	).toEqual([1.8, 1.8, 1]);
	const [pdf] = await compileUpload(upload);
	const { pages } = await extractPdfSnapshot(pdf.slice().buffer);
	const items = pages[0].items.filter((item) => item.text.trim());
	expect(items.filter((item) => item.text.startsWith('Wide'))).toHaveLength(3);
	for (const item of items) expect(item.width).toBeLessThanOrEqual(82.1);
});

it('wraps at the width left by an intrinsic sibling, gap and padding', async () => {
	const text = 'This child wraps inside the remaining track. '.repeat(3);
	const renderer = new remote.Renderer({ margin: 0 }).add(
		new remote.Row(
			[
				new remote.Text('Invoice #'),
				new remote.Column(
					[new remote.Text(text), new remote.Text('bottom', { flex: 1 })],
					{ flex: 1, height: 220, padding: 4, alignItems: 'stretch' },
				),
			],
			{ width: 220, gap: 7 },
		),
	);
	const [pdf] = await compileUpload(await readUpload(renderer));
	const { pages } = await extractPdfSnapshot(pdf.slice().buffer);
	const items = pages[0].items.filter((item) => item.text.trim());
	const invoice = items.find((item) => item.text === 'Invoice #');
	expect(invoice).toBeDefined();
	if (!invoice) throw new Error('Missing intrinsic sibling');
	const wrapped = items.filter(
		(item) => item.text !== 'Invoice #' && item.text !== 'bottom',
	);
	expect(wrapped.length).toBeGreaterThan(1);
	expect(
		wrapped
			.map((item) => item.text)
			.join(' ')
			.replace(/\s+/g, ' ')
			.trim(),
	).toBe(text.trim());
	for (const item of wrapped) {
		expect(item.x).toBeCloseTo(invoice.x + invoice.width + 7 + 4, 0);
		expect(item.x + item.width).toBeLessThanOrEqual(216.1);
	}
	expect(items.find((item) => item.text === 'bottom')?.y).toBeLessThan(
		wrapped.at(-1)?.y ?? 0,
	);
});

it('preserves padded vertical flex weights and nested intrinsic siblings', async () => {
	const renderer = new remote.Renderer().add(
		new remote.Column(
			[
				new remote.Row(
					[
						new remote.Text(
							'A station name that spans several lines at this width',
						),
					],
					{
						flex: 1,
						padding: 6,
						alignItems: 'center',
					},
				),
				new remote.Text('Reviewed', { flex: 2 }),
			],
			{ width: 170, height: 190, padding: 8, gap: 5 },
		),
		new remote.Column(
			['A', 'Longer label', 'Third', 'D'].map(
				(label, i) =>
					new remote.Row(
						[
							new remote.Text(label),
							new remote.Text(
								'A longer description that wraps in the remaining space.',
								{ flex: 1 },
							),
							new remote.Text(String(i)),
						],
						{ width: 290, gap: 7 },
					),
			),
		),
	);
	const upload = await readUpload(renderer);
	const [column, nested] = JSON.parse(upload.document).sections[0].body;
	expect(column).toMatchObject({
		width: { fixed: 170 },
		height: 190,
		inset: [8, 8, 8, 8],
		rowGap: 5,
		body: {
			column: [
				{ grow: 1, inset: [6, 6, 6, 6], alignItems: 'center' },
				{ grow: 2 },
			],
		},
	});
	expect(nested.body.column).toHaveLength(4);
	for (const row of nested.body.column) {
		expect(row).toMatchObject({
			width: { fixed: 290 },
			columnGap: 7,
			body: { row: [{ width: 'fit' }, { grow: 1 }, { width: 'fit' }] },
		});
	}
});

it('renders page references in a footer with a non-default language', async () => {
	const renderer = new remote.Renderer({ lang: 'de' })
		.setFooter(
			new remote.Row(
				[
					new remote.Text('Uhrzeit'),
					new remote.Text([remote.Ref.page(), '/', remote.Ref.pages()]),
				],
				{ gap: 5 },
			),
		)
		.add(
			new remote.Text('Start'),
			new remote.PageBreak(),
			new remote.Text('Ende'),
		);
	const upload = await readUpload(renderer);
	expect(JSON.parse(upload.document).lang).toBe('de');
	const [pdf, count] = await compileUpload(upload);
	expect(count).toBe(2);
	const { pages } = await extractPdfSnapshot(pdf.slice().buffer);
	expect(
		pages.map((page) =>
			page.items
				.map((item) => item.text)
				.join('')
				.replaceAll(' ', ''),
		),
	).toEqual(['StartUhrzeit1/2', 'EndeUhrzeit2/2']);
});

it('deduplicates intrinsic backgrounds without client probes', async () => {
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
	expect(Object.values(upload.resources).sort()).toEqual([
		'https://example.org/logo.png',
		'key-file:fixed.png',
		'key-file:logo.png',
	]);
	const document = JSON.parse(upload.document);
	const path = Object.keys(upload.resources).find(
		(path) => upload.resources[path] === backgroundImage,
	);
	expect(document.background.path).toBe(path);
	expect(
		document.sections[0].body
			.slice(0, 4)
			.map((node: { background: unknown }) => node.background),
	).toMatchObject([
		{ path, size: 'cover' },
		{ path, size: 'contain' },
		{ path, size: [null, [0, 0.1]] },
		{ path, size: [[0, 0.5], null] },
	]);
	for (const path of Object.keys(upload.resources))
		upload.files[path] = await readFile('images/logo.png');
	const [, pages] = await compileUpload(upload);
	expect(pages).toBe(1);
});

it('uses supplied image info and key files without probing the network', async () => {
	const fetch = vi.fn(async () => {
		throw Error('unexpected fetch');
	});
	const renderer = new remote.Renderer({ fetch, delegateResources: true });
	const info = remote.rasterInfo(await readFile('images/logo.png'));
	renderer.addFont(remote.keyFile('body.ttf'));
	renderer.add(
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
	const upload = await readUpload(renderer);
	expect(fetch).not.toHaveBeenCalled();
	expect(upload.registrations).toEqual([{ url: 'key-file:body.ttf' }]);
	expect(Object.values(upload.resources)).toContain('key-file:logo.png');
	for (const node of JSON.parse(upload.document).sections[0].body)
		expect(node).toMatchObject({
			width: { fixed: 152 },
			body: { image: { info: [1216, 192] } },
		});
	expect(() => remote.keyFile('../logo')).toThrow();
});

it('delegates fixed artwork and ordered fonts without a browser fetch', async () => {
	const origin = 'https://cdn.example.org';
	const url = `${origin}/variable.ttf`;
	const fetch = vi.fn(async () => {
		throw Error('unexpected request');
	});
	const renderer = new remote.Renderer({
		delegateResources: true,
		fetch,
		fontPreset: 'none',
	});
	expect(renderer.addFont(url)).toBeUndefined();
	renderer.addFont(url);
	const font = await readFile('tests/fixtures/DejaVuSerif-Bold.ttf');
	renderer.addFont(font, { fontFamily: 'Heading' });
	const logo = new remote.Image(`${origin}/logo.png`, {
		width: 100,
		height: 20,
	});
	renderer.add(
		new remote.Text('Default'),
		new remote.Paragraph('Title', { fontFamily: 'Heading' }),
		logo,
		logo,
	);
	const upload = await readUpload(renderer);
	expect(fetch).not.toHaveBeenCalled();
	expect(upload.registrations).toEqual([{ url }, { upload: 0 }]);
	expect(Buffer.from(upload.fonts[0])).toEqual(font);
	expect(upload.resources).toEqual({ 'assets/image-0': `${origin}/logo.png` });
	expect(upload.files).toEqual({});
	const body = JSON.parse(upload.document).sections[0].body;
	expect(body.slice(0, 2)).toMatchObject([
		{ body: { text: { family: '\0font:0' } } },
		{ body: { text: { family: '\0font:1' } } },
	]);
	expect(body[2].body.image.path).toBe('assets/image-0');
	expect(body[3].body.image.path).toBe('assets/image-0');
	expect((await readUpload(renderer)).resources).toEqual(upload.resources);
});

it('defers delegated intrinsic image sizing and authorization to the server', async () => {
	const origin = 'https://cdn.example.org';
	const fetch = vi.fn(async () => {
		throw Error('unexpected fetch');
	});
	const renderer = new remote.Renderer({ fetch, delegateResources: true });
	const image = new remote.Image(`${origin}/photo.png`, {
		width: 120,
		height: 'auto',
	});
	const other = 'https://other.example.org/logo.png';
	renderer.add(
		image,
		image,
		new remote.Image(other, { width: 120, height: 20 }),
	);
	const upload = await readUpload(renderer);
	expect(fetch).not.toHaveBeenCalled();
	expect(Object.values(upload.resources).sort()).toEqual([
		`${origin}/photo.png`,
		other,
	]);
	expect(upload.files).toEqual({});
	expect(upload).not.toHaveProperty('resourceOrigins');
	for (const path of Object.keys(upload.resources))
		upload.files[path] = await readFile('images/logo.png');
	const [, count] = await compileUpload(upload);
	expect(count).toBe(1);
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

it('uploads only referenced artwork and preserves custom font aliases', async () => {
	const png = await readFile('images/logo.png');
	const font = await readFile('tests/fixtures/DejaVuSerif-Bold.ttf');
	const fetch = vi.fn(async () => new Response(png));
	const renderer = new remote.Renderer({ fetch, fontPreset: 'latin-cyrillic' });
	renderer.addFont(font, { fontFamily: 'Heading' });
	await renderer.getImageDimensions('https://example.org/unused.png');
	const image = new remote.Image('https://example.org/logo.png', {
		width: 50,
		height: 20,
	});
	renderer.add(new remote.H1('Cover', { fontFamily: 'Heading' }), image, image);
	const upload = await readUpload(renderer);
	expect(fetch).toHaveBeenCalledTimes(2);
	expect(Object.keys(upload.files)).toHaveLength(1);
	expect(upload.fonts).toHaveLength(1);
	expect(upload).toMatchObject({
		version: 2,
		fontPreset: 'latin-cyrillic',
		styles: 'normal',
	});
	expect(upload.registrations).toEqual([{ upload: 0 }]);
	expect(Buffer.from(upload.fonts[0])).toEqual(font);
	const body = JSON.parse(upload.document).sections[0].body;
	expect(body[0].body.text).toMatchObject({
		family: '\0font:0',
		paragraphs: [{ heading: 1 }],
	});
	expect(body[1].body.image.path).toBe(body[2].body.image.path);
	expect(Buffer.from(upload.files[body[1].body.image.path])).toEqual(png);
});

it('renders explicit page sizes, first-page footers and native page fields', async () => {
	const renderer = new remote.Renderer();
	renderer.add(new remote.H1('Cover'));
	renderer.setFooter(
		new remote.Text([remote.Ref.page(), '/', remote.Ref.pages()]),
		{
			firstPage: new remote.Text('First'),
		},
	);
	renderer.addPage(new remote.Text('Second'), { size: [400, 300] });
	const [pdf, count, warnings] = await compileUpload(
		await readUpload(renderer),
	);
	expect(warnings).toEqual([]);
	expect(count).toBe(2);
	const { pages } = await extractPdfSnapshot(pdf.slice().buffer);
	expect(pages[1]).toMatchObject({ width: 400, height: 300 });
	expect(
		pages.map((page) => page.items.map((item) => item.text).join('')),
	).toEqual(['CoverFirst', 'Second2/2']);
});

it('renders contents and resolves forward heading pages in an accessible document', async () => {
	const renderer = new remote.Renderer({
		lang: 'en',
		title: 'Report',
		pdfStandard: 'ua-1',
	})
		.setFooter(new remote.Text([remote.Ref.page(), ' / ', remote.Ref.pages()]))
		.add(
			new remote.TableOfContents(),
			new remote.PageBreak(),
			new remote.H1('Report'),
		);
	const upload = await readUpload(renderer);
	expect(JSON.parse(upload.document)).toMatchObject({
		lang: 'en',
		title: 'Report',
		ua: true,
	});
	const [pdf, count, warnings] = await compileUpload(upload);
	expect(count).toBe(2);
	expect(warnings).toEqual([]);
	const { pages } = await extractPdfSnapshot(pdf.slice().buffer);
	expect(
		pages.map((page) =>
			page.items.map((item) => item.text.trim()).filter(Boolean),
		),
	).toEqual([
		['Report', '2', '1 / 2'],
		['Report', '2 / 2'],
	]);
});

it.each([0, 72])(
	'aligns or splits stretched wrapped cells after %i points',
	async (height) => {
		const renderer = new remote.Renderer({ size: [240, 150], margin: 10 });
		if (height) renderer.add(new remote.Node({ height }));
		renderer.add(
			new remote.Row(
				[
					...['Left', 'Right', 'A\nB\nC\nD'].map(
						(text) =>
							new remote.Column([new remote.Text(text)], { width: 100 }),
					),
					new remote.Text('End', { alignContent: 'end', width: 100 }),
				],
				{ width: 220, gap: [10, 8], flexWrap: 'wrap' },
			),
		);
		const [pdf] = await compileUpload(await readUpload(renderer));
		const { pages } = await extractPdfSnapshot(pdf.slice().buffer);
		const items = pages
			.flatMap((page) => page.items)
			.filter((item) => item.text.trim());
		expect(
			items.filter((item) => item.text !== 'End').map((item) => item.text),
		).toEqual(['Left', 'Right', 'A', 'B', 'C', 'D']);
		expect(items.filter((item) => item.text === 'End')).toHaveLength(1);
		// Each cell fragments independently. End aligns with the last line of
		// the adjacent cell's first fragment, not its continuation page.
		const end = pages[0].items.find((item) => item.text === 'End');
		const adjacent = pages[0].items.find(
			(item) => item.text === (height ? 'A' : 'D'),
		);
		expect(end).toBeDefined();
		expect(adjacent).toBeDefined();
		expect(end?.y).toBe(adjacent?.y);
		expect(pages).toHaveLength(height ? 2 : 1);
	},
);

it('preserves wrapped flex bases, caps and nested track weights', async () => {
	const renderer = new remote.Renderer().add(
		new remote.Row(
			[
				new remote.Column([new remote.Text('Customer reference number')], {
					width: 'fit-content',
					padding: 3,
				}),
				new remote.Text('cap', { flex: 3, flexBasis: 40, maxWidth: '20%' }),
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
					{
						flex: 1,
						flexBasis: '35%',
						alignItems: 'stretch',
						padding: 4,
						height: 80,
					},
				),
				new remote.Text('next', { flex: 1, flexBasis: 210 }),
				new remote.Text('tail'),
			],
			{ width: 360, gap: 6, rowGap: 11, flexWrap: 'wrap', minHeight: 150 },
		),
	);
	const row = JSON.parse((await readUpload(renderer)).document).sections[0]
		.body[0];
	expect(row).toMatchObject({
		width: { fixed: 360 },
		columnGap: 6,
		rowGap: 11,
		wrap: true,
		minimum: 150,
		body: {
			row: [
				{ width: 'fit', inset: [3, 3, 3, 3] },
				{ grow: 3, basis: { fixed: 40 }, maxWidth: { percent: 0.2 } },
				{
					grow: 1,
					basis: { percent: 0.35 },
					height: 80,
					alignItems: 'stretch',
					inset: [4, 4, 4, 4],
				},
				{ grow: 1, basis: { fixed: 210 } },
				{ width: 'fit' },
			],
		},
	});
	expect(row.body.row[2].body.column[0].body.row).toMatchObject([
		{ width: 'fit' },
		{ grow: 1 },
		{ grow: 2 },
	]);
});

it('preserves repeated grid cells and automatic versus fixed track geometry', async () => {
	const renderer = new remote.Renderer().add(
		new remote.Grid(
			['same', 'same', 'short', 'a longer label', 'last', 'end'].map(
				(label) => new remote.Cell(label),
			),
			{
				gridTemplateColumns: [150, 150],
				gridTemplateRows: ['auto', 40, 'auto'],
			},
		),
	);
	const grid = JSON.parse((await readUpload(renderer)).document).sections[0]
		.body[0].body.grid;
	expect(grid.columns).toEqual([150, 150]);
	expect(grid.rows).toEqual([null, 40, null]);
	expect(
		grid.cells.map((row: { label: string }[]) => row.map((cell) => cell.label)),
	).toEqual([
		['same', 'same'],
		['short', 'a longer label'],
		['last', 'end'],
	]);
});

it('expands automatic grid rows for wrapped nested labels and repeated labels with different heights', async () => {
	const labels = [
		'A',
		'B',
		'Long enough to wrap across several lines in this narrow cell',
		'C',
		'A',
		'D',
	];
	const renderer = new remote.Renderer({ margin: 0 }).add(
		new remote.Grid(
			labels.map(
				(label, i) =>
					new remote.Cell(
						new remote.Column(
							[
								new remote.Row(
									[
										new remote.Text(
											label,
											i === 4
												? {
														fontSize: 11,
														lineHeight: 5,
														textBox: 'trim-start cap text',
													}
												: { fontSize: i % 2 ? 19 : 11 },
										),
									],
									{ width: 'fit-content', gap: 4 },
								),
								new remote.Text(`Plot ${i}`),
								new remote.Node({
									width: '70%',
									height: 6,
									backgroundColor: '#006357',
								}),
							],
							{ padding: 6, gap: 3 },
						),
					),
			),
			{ gridTemplateColumns: [132, 165], gap: 7 },
		),
		new remote.Text('After grid'),
	);
	const [pdf, count, warnings] = await compileUpload(
		await readUpload(renderer),
	);
	expect(count).toBe(1);
	expect(warnings).toEqual([]);
	const { pages } = await extractPdfSnapshot(pdf.slice().buffer);
	const items = pages[0].items.filter((item) => item.text.trim());
	const plots = items.filter((item) => /^Plot \d$/.test(item.text));
	expect(plots.map((item) => item.text)).toEqual(
		Array.from({ length: 6 }, (_, i) => `Plot ${i}`),
	);
	const long = items.filter(
		(item) =>
			item.x === items.find((item) => item.text === 'A')?.x &&
			!['A', 'After grid'].includes(item.text) &&
			!item.text.startsWith('Plot'),
	);
	expect(long.length).toBeGreaterThan(1);
	expect(long.map((item) => item.text).join(' ')).toBe(labels[2]);
	const repeated = items.filter((item) => item.text === 'A');
	expect(repeated).toHaveLength(2);
	expect(repeated[1].y - plots[4].y).toBeGreaterThan(
		repeated[0].y - plots[0].y,
	);
	const after = items.find((item) => item.text === 'After grid');
	expect(after).toBeDefined();
	for (const plot of plots) expect(after?.y).toBeLessThan(plot.y);
});

it('rejects a growing item with no inner width during native rendering', async () => {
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
	await expect(compileUpload(upload)).rejects.toThrow(
		/No width remains|padding|inner width/i,
	);
});

it('leaves reserved header height checks to native rendering', async () => {
	const renderer = new remote.Renderer().setHeader(
		new remote.Text('Too tall'),
		{ height: 2 },
	);
	const upload = await readUpload(renderer);
	expect(JSON.parse(upload.document).sections[0].header.height).toBe(2);
	await expect(compileUpload(upload)).rejects.toThrow(
		/header.*height|header.*reserved/i,
	);
});

it('paginates wrapped table rows with asymmetric padding and repeating headers', async () => {
	const long = 'Continue along the river and turn left at the station';
	const entries = Array.from({ length: 10 }, (_, i) => [
		i ? `Stop ${i}` : 'Stop',
		i % 2 ? long : 'Route',
	]).flat();
	const renderer = new remote.Renderer({ size: [240, 180], margin: 10 }).add(
		new remote.Table(
			entries.map(
				(text, i) =>
					new remote.Cell(
						text,
						i % 2 ? { paddingBottom: 8 } : { paddingTop: 11 },
					),
			),
			{ gridTemplateColumns: [70, 150], headerRows: 1 },
		),
	);
	const [pdf, count] = await compileUpload(await readUpload(renderer));
	const { pages } = await extractPdfSnapshot(pdf.slice().buffer);
	expect(count).toBeGreaterThan(1);
	for (const page of pages) {
		const text = page.items.map((item) => item.text.trim()).filter(Boolean);
		expect(text.slice(0, 2)).toEqual(['Stop', 'Route']);
	}
	const labels = pages.flatMap((page) =>
		page.items
			.filter((item) => /^Stop \d+$/.test(item.text))
			.map((item) => item.text),
	);
	expect(labels).toEqual(Array.from({ length: 9 }, (_, i) => `Stop ${i + 1}`));
});

it('keeps multiline table rows together when they cross a page boundary', async () => {
	const renderer = new remote.Renderer({ size: [240, 128], margin: 10 }).add(
		new remote.Table(
			[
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
			].map((text) => new remote.Cell(new remote.Text(text))),
			{ gridTemplateColumns: [70, 150] },
		),
	);
	const [pdf] = await compileUpload(await readUpload(renderer));
	const { pages } = await extractPdfSnapshot(pdf.slice().buffer);
	expect(pages.length).toBeGreaterThan(1);
	const rowPage = pages.find((page) =>
		page.items.some((item) => item.text === 'D'),
	);
	expect(rowPage?.items.map((item) => item.text)).toEqual(
		expect.arrayContaining(['D', 'One', 'Two', 'Three']),
	);
	expect(
		pages.flatMap((page) => page.items.filter((item) => item.text === 'D')),
	).toHaveLength(1);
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
	const grid = JSON.parse(upload.document).sections[0].body[0].body.grid;
	expect(grid).toMatchObject({ columns: [140, 65], rows: [null, 30] });
	await expect(compileUpload(upload)).rejects.toThrow(
		/row 2.*track height|track height/i,
	);
});
