import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadImageBytes, rasterInfo } from '../shared/image-source.ts';

const logo = new URL('../images/logo.png', import.meta.url);

describe('loadImageBytes', () => {
	afterEach(() => vi.unstubAllGlobals());

	it.each([logo.href, fileURLToPath(logo)])(
		'loads PNG from %s',
		async (source) => {
			expect(rasterInfo(await loadImageBytes(source))).toEqual({
				format: 'PNG',
				orientation: 1,
				width: 1216,
				height: 192,
			});
		},
	);

	it('propagates file errors', async () => {
		await expect(loadImageBytes('images/missing.png')).rejects.toMatchObject({
			code: 'ENOENT',
		});
	});

	it('fetches data and blob URLs without altering the bytes', async () => {
		const bytes = Uint8Array.of(0xff, 0xd8, 0xff);
		const url = URL.createObjectURL(new Blob([bytes]));
		try {
			expect(await loadImageBytes(url)).toEqual(bytes);
			expect(await loadImageBytes('data:image/jpeg;base64,/9j/')).toEqual(
				bytes,
			);
		} finally {
			URL.revokeObjectURL(url);
		}
	});

	it('fetches relative URLs in browsers', async () => {
		vi.stubGlobal('window', {});
		const fetch = vi.fn().mockResolvedValue(new Response(Uint8Array.of(42)));
		vi.stubGlobal('fetch', fetch);
		expect(await loadImageBytes('logo.png')).toEqual(Uint8Array.of(42));
		expect(fetch).toHaveBeenCalledWith('logo.png');
	});

	it('reports HTTP status and source on unsuccessful responses', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn().mockResolvedValue(new Response(null, { status: 503 })),
		);
		const url = 'https://example.org/image.png';
		await expect(loadImageBytes(url)).rejects.toThrow(
			`Failed to load PDF image (503): ${url}`,
		);
		await expect(
			loadImageBytes(
				url,
				(status) => `Failed to load image from URL: ${url} (${status})`,
			),
		).rejects.toThrow(`Failed to load image from URL: ${url} (503)`);
	});
});

describe('rasterInfo', () => {
	it.each([0xc0, 0xc2])(
		'reads JPEG frame marker %i after metadata and fill bytes',
		(marker) => {
			const bytes = Uint8Array.of(
				0,
				0xff,
				0xd8,
				0xff,
				0xe1,
				0,
				4,
				0xff,
				0xc0,
				0xff,
				0xff,
				marker,
				0,
				11,
				8,
				1,
				2,
				3,
				4,
				1,
				1,
				0x11,
				0,
			);
			expect(rasterInfo(bytes.subarray(1))).toEqual({
				format: 'JPEG',
				orientation: 1,
				width: 772,
				height: 258,
			});
		},
	);

	it('rejects truncated PNG headers and zero dimensions', async () => {
		const bytes = await loadImageBytes(logo.href);
		expect(() => rasterInfo(bytes.subarray(0, 23))).toThrow(/invalid png/i);
		bytes.fill(0, 20, 24);
		expect(() => rasterInfo(bytes)).toThrow('Invalid image metadata.');
		bytes.fill(0, 16, 20);
		expect(() => rasterInfo(bytes)).toThrow(/invalid png/i);
	});

	it.each(['ff', 'ffe10001', 'ffc0000b08', 'ffda', 'ffd9'])(
		'rejects JPEGs without readable dimensions: %s',
		(hex) => {
			expect(() => rasterInfo(Buffer.from(`ffd8${hex}`, 'hex'))).toThrow(
				/jpg/i,
			);
		},
	);

	it('rejects unknown formats', () => {
		expect(() => rasterInfo(new Uint8Array())).toThrow('Unsupported file type');
	});
});
