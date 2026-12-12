import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { Delta, Image as Raster } from '../index.ts';
import { Image } from '../jspdf/Image.ts';
import { Renderer } from '../jspdf/Renderer.ts';

interface ImageFixture {
	path: string;
	width: number;
	height: number;
}

function readPngDimensions(filePath: string): {
	width: number;
	height: number;
} {
	const buffer = readFileSync(filePath);
	const signature = '89504e470d0a1a0a';
	if (buffer.subarray(0, 8).toString('hex') !== signature) {
		throw new Error(`Unsupported PNG fixture: ${filePath}`);
	}
	return {
		width: buffer.readUInt32BE(16),
		height: buffer.readUInt32BE(20),
	};
}

function loadFixture(fileName: string): ImageFixture {
	const fixturePath = path.resolve(process.cwd(), 'images', fileName);
	const { width, height } = readPngDimensions(fixturePath);
	return {
		path: fixturePath,
		width,
		height,
	};
}

const LOGO = loadFixture('logo.png');
const TEST_IMAGE = loadFixture('test.png');

function createRendererMock(fixtures: ImageFixture[]) {
	const fixtureMap = new Map(
		fixtures.map((fixture) => [fixture.path, fixture]),
	);
	const renderer = {
		getImageDimensions: vi.fn(async (imagePath: string) => {
			const fixture = fixtureMap.get(imagePath);
			if (!fixture) {
				throw new Error(`Unknown image fixture: ${imagePath}`);
			}
			return {
				width: fixture.width,
				height: fixture.height,
			};
		}),
		renderImage: vi.fn<Renderer['renderImage']>(),
		doc: {
			internal: {
				pageSize: {
					height: 1000,
				},
			},
		},
		marginBottom: 0,
		contentWidth: 3000,
	};
	const mock = renderer as typeof renderer & Renderer;
	mock.renderImage.mockResolvedValue(mock);
	return mock;
}

describe('Image loading', () => {
	it.each(['node', 'browser'])(
		'infers background, Image and Delta formats from bytes in %s',
		async (runtime) => {
			// 2x1 JPEG, deliberately labelled as a PNG.
			const jpeg =
				'data:image/png;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAMCAgICAgMCAgIDAwMDBAYEBAQEBAgGBgUGCQgKCgkICQkKDA8MCgsOCwkJDRENDg8QEBEQCgwSExIQEw8QEBD/wAALCAABAAIBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AVN//2Q==';
			const png = `data:image/jpeg;base64,${readFileSync(LOGO.path, 'base64')}`;
			const renderer = new Renderer({ backgroundImage: jpeg });
			const addImage = vi.spyOn(renderer.doc, 'addImage');
			if (runtime === 'browser') {
				vi.stubGlobal('Image', class {});
				vi.stubGlobal('createImageBitmap', async () => ({
					width: 2,
					height: 1,
					close() {},
				}));
				vi.stubGlobal('document', {
					createElement: () => ({
						getContext: () => ({ drawImage() {} }),
						toBlob: async (done: BlobCallback) =>
							done(await (await fetch(jpeg)).blob()),
					}),
				});
				vi.spyOn(renderer, 'getImageDimensions').mockResolvedValue({
					width: 2,
					height: 1,
				});
			}
			try {
				renderer.add(
					new Raster(png, { width: 20, height: 10 }),
					new Delta([{ insert: { image: jpeg }, attributes: { type: 'PNG' } }]),
				);
				const { diagnostics } = await renderer.toArrayBuffer();
				expect(diagnostics.errors).toEqual([]);
				expect(addImage.mock.calls).toMatchObject([
					{ 1: 'JPEG' },
					{ 1: 'PNG' },
					{ 1: 'JPEG' },
				]);
			} finally {
				vi.unstubAllGlobals();
			}
		},
	);

	it('does not treat inherited object keys as cached images', async () => {
		await expect(
			new Renderer().getImageDimensions('constructor'),
		).rejects.toMatchObject({ code: 'ENOENT' });
	});

	it.each(['node', 'browser'])(
		'retries failed %s downloads and reuses successful ones',
		async (runtime) => {
			const renderer = new Renderer();
			const url = 'https://example.org/logo.png';
			const fetch = vi
				.spyOn(globalThis, 'fetch')
				.mockResolvedValueOnce(new Response(null, { status: 503 }))
				.mockResolvedValueOnce(
					new Response(new Uint8Array(readFileSync(LOGO.path))),
				);
			if (runtime === 'browser') vi.stubGlobal('Image', class {});
			try {
				const draw = () => renderer.renderImage(url, 0, 0, 10, 10);
				await expect(draw()).rejects.toThrow('503');
				await Promise.all([draw(), draw()]);
				await draw();
				expect(fetch).toHaveBeenCalledTimes(2);
			} finally {
				fetch.mockRestore();
				vi.unstubAllGlobals();
			}
		},
	);

	it('retries failed browser dimension lookups', async () => {
		let attempts = 0;
		vi.stubGlobal(
			'Image',
			class {
				naturalWidth = 30;
				naturalHeight = 10;
				onerror!: (error: Error) => void;
				onload!: () => void;
				set src(_url: string) {
					queueMicrotask(() =>
						++attempts === 1
							? this.onerror(new Error('offline'))
							: this.onload(),
					);
				}
			},
		);
		try {
			const renderer = new Renderer();
			await expect(renderer.getImageDimensions('logo.png')).rejects.toThrow(
				'offline',
			);
			expect(await renderer.getImageDimensions('logo.png')).toEqual({
				width: 30,
				height: 10,
			});
		} finally {
			vi.unstubAllGlobals();
		}
	});
});

describe('Image auto sizing', () => {
	it('resolves height from width when height is auto', async () => {
		const renderer = createRendererMock([LOGO]);
		const image = new Image(LOGO.path, {
			width: 200,
			height: 'auto',
		});
		const expectedHeight = (200 * LOGO.height) / LOGO.width;

		await image.attach(renderer).render(10, 20);

		expect(renderer.getImageDimensions).toHaveBeenCalledWith(LOGO.path);
		const renderImageCall = renderer.renderImage.mock.calls[0];
		expect(renderImageCall[0]).toBe(LOGO.path);
		expect(renderImageCall[1]).toBe(10);
		expect(renderImageCall[2]).toBe(20);
		expect(renderImageCall[3]).toBe(200);
		expect(renderImageCall[4]).toBeCloseTo(expectedHeight, 12);
		expect(image.totalHeight).toBeCloseTo(expectedHeight, 12);
	});

	it('resolves width from height when width is auto', async () => {
		const renderer = createRendererMock([LOGO]);
		const image = new Image(LOGO.path, {
			width: 'auto',
			height: 120,
		});
		const expectedWidth = (120 * LOGO.width) / LOGO.height;

		await image.attach(renderer).render(0, 0);

		const renderImageCall = renderer.renderImage.mock.calls[0];
		expect(renderImageCall[0]).toBe(LOGO.path);
		expect(renderImageCall[1]).toBe(0);
		expect(renderImageCall[2]).toBe(0);
		expect(renderImageCall[3]).toBeCloseTo(expectedWidth, 12);
		expect(renderImageCall[4]).toBe(120);
	});

	it('uses intrinsic size when width and height are auto', async () => {
		const renderer = createRendererMock([TEST_IMAGE]);
		const image = new Image(TEST_IMAGE.path, {
			width: 'auto',
			height: 'auto',
		});

		await image.attach(renderer).render(0, 0);

		expect(renderer.renderImage).toHaveBeenCalledWith(
			TEST_IMAGE.path,
			0,
			0,
			TEST_IMAGE.width,
			TEST_IMAGE.height,
		);
	});

	it('does not load intrinsic dimensions when both values are numeric', async () => {
		const renderer = createRendererMock([TEST_IMAGE]);
		const image = new Image(TEST_IMAGE.path, {
			width: 111,
			height: 55,
		});

		await image.attach(renderer).render(0, 0);

		expect(renderer.getImageDimensions).not.toHaveBeenCalled();
		expect(renderer.renderImage).toHaveBeenCalledWith(
			TEST_IMAGE.path,
			0,
			0,
			111,
			55,
		);
	});

	it('scales both dimensions at the default body-width limit', async () => {
		const renderer = createRendererMock([TEST_IMAGE]);
		renderer.contentWidth = 160;
		const image = new Image(TEST_IMAGE.path, {
			width: 240,
			height: 90,
		});

		await image.attach(renderer).render(0, 0);

		expect(renderer.renderImage).toHaveBeenCalledWith(
			TEST_IMAGE.path,
			0,
			0,
			160,
			60,
		);
	});

	it('fits intrinsic image size into max width and height', async () => {
		const renderer = createRendererMock([LOGO]);
		const image = new Image(LOGO.path, {
			maxWidth: 140,
			maxHeight: 50,
		});
		const expectedScale = Math.min(140 / LOGO.width, 50 / LOGO.height, 1);

		await image.attach(renderer).render(0, 0);

		const renderImageCall = renderer.renderImage.mock.calls[0];
		expect(renderImageCall[3]).toBeCloseTo(LOGO.width * expectedScale, 12);
		expect(renderImageCall[4]).toBeCloseTo(LOGO.height * expectedScale, 12);
		expect(renderImageCall[3]).toBeLessThanOrEqual(140);
		expect(renderImageCall[4]).toBeLessThanOrEqual(50);
	});

	it('scales down resolved auto-size dimensions to max bounds', async () => {
		const renderer = createRendererMock([LOGO]);
		const image = new Image(LOGO.path, {
			width: 200,
			height: 'auto',
			maxWidth: 120,
			maxHeight: 40,
		});
		const autoHeight = (200 * LOGO.height) / LOGO.width;
		const expectedScale = Math.min(120 / 200, 40 / autoHeight, 1);

		await image.attach(renderer).render(0, 0);

		const renderImageCall = renderer.renderImage.mock.calls[0];
		expect(renderImageCall[3]).toBeCloseTo(200 * expectedScale, 12);
		expect(renderImageCall[4]).toBeCloseTo(autoHeight * expectedScale, 12);
	});

	it('does not upscale when image already fits max bounds', async () => {
		const renderer = createRendererMock([LOGO]);
		const image = new Image(LOGO.path, {
			width: 90,
			height: 30,
			maxWidth: 300,
			maxHeight: 300,
		});

		await image.attach(renderer).render(0, 0);

		expect(renderer.renderImage).toHaveBeenCalledWith(LOGO.path, 0, 0, 90, 30);
	});
});
