import { readFileSync } from 'node:fs';
import { decode, encode } from 'fast-png';
import { getDocument, OPS } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import bold from '../fonts/bold.ts';
import { Column, Image, PageBreak, Text } from '../index.ts';
import { Renderer as JsPdf } from '../jspdf/Renderer.ts';
import { DownloadTracker } from '../shared/download.ts';
import { loadImageBytes } from '../shared/image-source.ts';
import { Renderer as Typst } from '../typst.ts';
import { renderPdf } from './render-pdf.ts';

const png = new Uint8Array(readFileSync('images/logo.png'));
const font = Buffer.from(bold, 'base64');
const fontUrl = 'https://example.org/bold.ttf';
const url = 'https://example.org/logo.png';
const fixed = { width: 64, height: 10 };

afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

// Inspect the embedded pixels before canvas scaling or alpha compositing.
async function embeddedImage(source: string) {
	const renderer = new JsPdf().add(new Image(source, fixed));
	const task = getDocument({
		data: new Uint8Array(await renderPdf(renderer)),
		stopAtErrors: true,
	});
	try {
		const page = await (await task.promise).getPage(1);
		const { fnArray, argsArray } = await page.getOperatorList();
		const [id] = argsArray[fnArray.indexOf(OPS.paintImageXObject)];
		const image = await new Promise<{
			width: number;
			height: number;
			data: Uint8Array | Uint8ClampedArray;
		}>((resolve) => page.objs.get(id, resolve));
		return {
			width: image.width,
			height: image.height,
			data: Buffer.from(image.data),
		};
	} finally {
		await task.destroy();
	}
}

it.each(['images/fold.png', 'images/logo.png'])(
	'jsPDF preserves all samples of %s at original resolution',
	async (source) => {
		// fold has seven IDAT chunks, logo has a separate PDF alpha mask.
		const { width, height, data } = decode(readFileSync(source));
		const embedded = await embeddedImage(source);
		expect([embedded.width, embedded.height]).toEqual([width, height]);
		expect(embedded.data.equals(Buffer.from(data))).toBe(true);
	},
);

// Each 4×2 fixture contains two red columns followed by two blue columns.
it.each([
	['gif', 'R0lGODlhBAACAPAAAP8AAAAA/yH5BAAAAAAALAAAAAAEAAIAAAIEBBKGBQA7'],
	['webp', 'UklGRiIAAABXRUJQVlA4TBYAAAAvA0AAAA8Q87//8x8OFAIIgIImov/x'],
	[
		'bmp',
		'Qk1OAAAAAAAAADYAAAAoAAAABAAAAAIAAAABABgAAAAAABgAAAAAAAAAAAAAAAAAAAAAAAAAAAD/AAD//wAA/wAAAAD/AAD//wAA/wAA',
	],
])('jsPDF embeds %s using its registered codec', async (format, data) => {
	const image = await embeddedImage(`data:image/${format};base64,${data}`);
	expect([image.width, image.height]).toEqual([4, 2]);
	expect(image.data.toString('hex')).toBe('ff0000ff00000000ff0000ff'.repeat(2));
});

it.each([
	[
		'grayscale',
		'iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAAAAADRSSBWAAAAAnRSTlMAAHaTzTgAAAALSURBVHheY2B4BQAA7QDrI7hRKQAAAABJRU5ErkJggg==',
		[0, 0, 0, 0, 234, 234, 234, 255],
	],
	[
		'RGB',
		'iVBORw0KGgoAAAANSUhEUgAAAAMAAAABCAIAAACUgoPjAAAABnRSTlMAAAAAAABupgeRAAAAD0lEQVR4XmMAAZ5LjAwMAAORAOAQIVSFAAAAAElFTkSuQmCC',
		[0, 0, 0, 0, 0, 12, 210, 255, 1, 0, 0, 255],
	],
] as const)(
	'jsPDF preserves a black tRNS key in %s PNGs',
	async (_, data, rgba) => {
		const image = await embeddedImage(`data:image/png;base64,${data}`);
		expect([...image.data]).toEqual(rgba);
	},
);

it('jsPDF validates the PNG checksum before reusing the compressed stream', () => {
	const bytes = Buffer.from(
		encode({ width: 1, height: 1, channels: 3, data: Uint8Array.of(1, 2, 3) }),
	);
	const idat = bytes.indexOf('IDAT');
	bytes[idat + 4 + bytes.readUInt32BE(idat - 4)] ^= 1;
	expect(() =>
		new JsPdf().doc.addImage(bytes, 'PNG', 0, 0, 1, 1, undefined, 'FAST'),
	).toThrow(/CRC mismatch for chunk IDAT/);
});

it('jsPDF preserves grayscale and alpha across row boundaries', async () => {
	const data = Uint8Array.of(250, 0, 8, 128, 17, 255, 222, 1, 0, 254, 83, 64);
	const bytes = encode({ width: 3, height: 2, channels: 2, data });
	const embedded = await embeddedImage(
		`data:image/png;base64,${Buffer.from(bytes).toString('base64')}`,
	);
	expect([...embedded.data]).toEqual([
		250, 250, 250, 0, 8, 8, 8, 128, 17, 17, 17, 255, 222, 222, 222, 1, 0, 0, 0,
		254, 83, 83, 83, 64,
	]);
});

it('keeps jsPDF page streams compressed after exporting images', async () => {
	const renderer = new JsPdf().add(
		new Image('images/logo.png', fixed),
		new Text('Coastal survey. '.repeat(30)),
	);
	for (let i = 0; i < 2; i++) {
		const { pdf } = await renderer.toUint8Array();
		expect(pdf).not.toBeNull();
		const [page] = new TextDecoder().decode(pdf ?? undefined).split('stream');
		expect(page).toContain('/Filter /FlateDecode');
	}
});

describe.each([
	['jsPDF', JsPdf],
	['Typst', Typst],
] as const)('%s image downloads', (_engine, Renderer) => {
	it('uses custom fetch for remote images and browser-relative SVGs', async () => {
		const fetch = vi.fn(
			async (source: string) =>
				new Response(source === url ? png : '<svg width="23" height="11"/>'),
		);
		const renderer = new Renderer({ fetch });
		renderer.add(new Image(url, fixed), new Image('images/logo.png', fixed));
		const result = await renderer.toArrayBuffer();
		expect(result.diagnostics.errors).toEqual([]);
		expect(result.metrics.downloadCount).toBe(1);
		vi.stubGlobal('location', new URL('https://example.org/'));
		vi.stubGlobal('window', {});
		expect(await renderer.getSvgDimensions('/icon.svg')).toEqual({
			width: 23,
			height: 11,
		});
		expect(fetch.mock.calls).toEqual([[url], ['/icon.svg']]);
	});

	it('shares pending and completed font loads across aliases only within a renderer', async () => {
		const fetch = vi.fn(async () => new Response(font));
		const renderer = new Renderer({ fetch, fontPreset: 'none' });
		await Promise.all(
			['First', 'Second'].map((fontFamily) =>
				renderer.addFont(fontUrl, { fontFamily }),
			),
		);
		await renderer.addFont(fontUrl, { fontFamily: 'Third' });
		for (const fontFamily of ['First', 'Second', 'Third'])
			renderer.add(new Text(fontFamily, { fontFamily, fontWeight: 'bold' }));
		const result = await renderer.toArrayBuffer();
		expect(result.diagnostics.errors).toEqual([]);
		expect(result.metrics.downloadCount).toBe(0);
		expect(fetch).toHaveBeenCalledOnce();
		await new Renderer({ fetch }).addFont(fontUrl);
		expect(fetch).toHaveBeenCalledTimes(2);
	});

	it('evicts failed downloads and malformed fonts', async () => {
		const fetch = vi
			.fn<typeof globalThis.fetch>()
			.mockResolvedValueOnce(new Response(null, { status: 503 }))
			.mockResolvedValueOnce(new Response('bad font'))
			.mockResolvedValueOnce(new Response(font));
		const renderer = new Renderer({ fetch });
		await expect(renderer.addFont(fontUrl)).rejects.toThrow('503');
		await expect(renderer.addFont(fontUrl)).rejects.toThrow();
		await renderer.addFont(fontUrl);
		expect(fetch).toHaveBeenCalledTimes(3);
	});

	it('does not fetch fixed artwork during standalone measurement', async () => {
		const fetch = vi
			.spyOn(globalThis, 'fetch')
			.mockRejectedValue(new Error('offline'));
		const image = new Image(url, { ...fixed, objectFit: 'cover' });
		expect(await new Renderer().measure(image)).toMatchObject(fixed);
		expect(fetch).not.toHaveBeenCalled();
	});

	if (Renderer === JsPdf) {
		it('does not download fixed artwork measured inside a page factory', async () => {
			const fetch = vi.fn(async () => new Response(null, { status: 404 }));
			const renderer = new Renderer({ fetch });
			renderer.addPage(async () => {
				const { height } = await renderer.measure(
					new Column([new Image(url, fixed)]),
				);
				expect(height).toBe(10);
				return new Text('Body');
			});
			const result = await renderer.toArrayBuffer();
			expect(result.diagnostics.errors).toEqual([]);
			expect(fetch).not.toHaveBeenCalled();
		});

		it('does not download fixed artwork used only in a provisional footer', async () => {
			const fetch = vi.fn(async () => new Response(null, { status: 404 }));
			const renderer = new Renderer({ fetch });
			renderer.setFooter(({ totalPages }) =>
				totalPages === 1 ? new Image(url, fixed) : new Text('Footer'),
			);
			renderer.add(
				new Text('A', { height: 40 }),
				new PageBreak(),
				new Text('B'),
			);
			const result = await renderer.toArrayBuffer();
			expect(result.totalPages).toBe(2);
			expect(fetch).not.toHaveBeenCalled();
		});

		it('counts only font requests made during rendering', async () => {
			const renderer = new Renderer();
			vi.spyOn(globalThis, 'fetch').mockImplementation(
				async () => new Response(font),
			);
			await renderer.addFont('https://example.org/a.ttf', {
				fontFamily: 'First',
			});
			renderer.addPage(async () => {
				await renderer.addFont('https://example.org/b.ttf', {
					fontFamily: 'Second',
				});
				return new Image('images/logo.png', fixed);
			});
			const result = await renderer.toArrayBuffer();
			expect(result.diagnostics.errors).toEqual([]);
			expect(result.metrics.downloadCount).toBe(1);
		});
	}
	it('overlaps fixed and auto images, reusing pending and completed loads', async () => {
		const renderer = new Renderer();
		renderer.add(
			new Image(url, fixed),
			new Image(`${url}?2`, fixed),
			new Image(`${url}?3`, { width: 64, height: 'auto' }),
			new Image(url, fixed),
		);
		let finish!: () => void;
		const pending = new Promise<void>((resolve) => {
			finish = resolve;
		});
		const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
			await pending;
			return new Response(png);
		});
		const result = renderer.toArrayBuffer();
		await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(3));
		finish();
		const { metrics, diagnostics } = await result;
		expect(diagnostics.errors).toEqual([]);
		expect(metrics.downloadCount).toBe(3);
		expect(metrics.downloadMs).toBeGreaterThan(0);
		expect(metrics.downloadMs).toBeLessThanOrEqual(metrics.durationMs);
		const cached = await renderer.toArrayBuffer();
		expect(cached.diagnostics.errors).toEqual([]);
		expect(cached.metrics).toMatchObject({ downloadCount: 0, downloadMs: 0 });
		expect(fetch).toHaveBeenCalledTimes(3);
	});

	it('counts failed attempts and retries on the next render', async () => {
		const renderer = new Renderer();
		renderer.add(new Image(url, fixed));
		vi.spyOn(globalThis, 'fetch')
			.mockResolvedValueOnce(new Response(null, { status: 503 }))
			.mockResolvedValueOnce(new Response(png));
		const failed = await renderer.toArrayBuffer();
		expect(failed.pdf).toBeNull();
		expect(failed.metrics.downloadCount).toBe(1);
		const retry = await renderer.toArrayBuffer();
		expect(retry.diagnostics.errors).toEqual([]);
		expect(retry.metrics.downloadCount).toBe(1);
	});
});

it('shares the browser raster between measurement and drawing', async () => {
	vi.stubGlobal('Image', class {});
	const fetch = vi
		.spyOn(globalThis, 'fetch')
		.mockResolvedValue(new Response(png));
	const renderer = new JsPdf();
	renderer.add(new Image(url, { width: 64, height: 'auto' }));
	const result = await renderer.toArrayBuffer();
	expect(result.diagnostics.errors).toEqual([]);
	expect(result.metrics.downloadCount).toBe(1);
	expect(fetch).toHaveBeenCalledOnce();
});

it('excludes file, data and blob sources', async () => {
	const fetch = vi.fn<typeof globalThis.fetch>();
	const tracker = new DownloadTracker(fetch);
	const blob = URL.createObjectURL(new Blob([png]));
	try {
		for (const source of ['images/logo.png', 'data:,hello', blob])
			await loadImageBytes(source, undefined, tracker);
		expect(tracker.count).toBe(0);
		expect(tracker.durationMs).toBe(0);
		expect(fetch).not.toHaveBeenCalled();
	} finally {
		URL.revokeObjectURL(blob);
	}
});

it('times overlapping intervals once and ignores stale completions after reset', () => {
	const tracker = new DownloadTracker();
	let now = 0;
	vi.spyOn(performance, 'now').mockImplementation(() => now);
	const first = tracker.start();
	now = 5;
	const second = tracker.start();
	now = 10;
	first();
	now = 15;
	second();
	now = 25;
	const stale = tracker.start();
	now = 30;
	expect(tracker.durationMs).toBe(20);
	tracker.reset();
	const next = tracker.start();
	now = 35;
	stale();
	now = 40;
	next();
	expect(tracker.durationMs).toBe(10);
	expect(tracker.count).toBe(1);
});
