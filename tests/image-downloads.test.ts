import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import bold from '../fonts/bold.ts';
import { Column, Image, PageBreak, Text } from '../index.ts';
import { Renderer as JsPdf } from '../jspdf/Renderer.ts';
import { DownloadTracker } from '../shared/download.ts';
import { loadImageBytes } from '../shared/image-source.ts';
import { Renderer as Typst } from '../typst/renderer.ts';

const png = new Uint8Array(readFileSync('images/logo.png'));
const font = Buffer.from(bold, 'base64');
const fontUrl = 'https://example.org/bold.ttf';
const url = 'https://example.org/logo.png';
const fixed = { width: 64, height: 10 };

afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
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
		await new Renderer().measure(new Image(url, fixed));
		expect(fetch).not.toHaveBeenCalled();
	});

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
		renderer.add(new Text('A', { height: 40 }), new PageBreak(), new Text('B'));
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
