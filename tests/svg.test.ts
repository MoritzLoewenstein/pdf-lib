import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { getDocument, OPS } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { describe, expect, it } from 'vitest';
import { Svg } from '../index.ts';
import * as jspdf from '../jspdf.ts';
import * as typst from '../typst.ts';
import { firstPage } from './integration/helpers.ts';
import { renderPdf } from './render-pdf.ts';

const fixture = new URL('./fixtures/vector.svg', import.meta.url);
const source = await readFile(fixture, 'utf8');

describe.each([
	['jsPDF', jspdf],
	['Typst', typst],
] as const)('%s Svg', (_name, api) => {
	it.each([
		[{}, 100, 100],
		[{ width: 180, height: 'auto' }, 180, 90],
		[{ width: 'auto', height: 30 }, 60, 30],
		[{ width: 'auto', height: 'auto' }, 240, 120],
		[{ maxWidth: 180, maxHeight: 40 }, 80, 40],
		[{ width: 60, height: 20, maxWidth: 120 }, 60, 20],
	] as const)(
		'resolves Image-compatible sizing %j',
		async (settings, width, height) => {
			const renderer = new api.Renderer();
			const node = new Svg(source, { ...settings });
			renderer.add(node);
			const measured = await renderer.measure(node);
			expect(measured.width).toBe(width);
			expect(measured.height).toBeCloseTo(height);
		},
	);

	it.each([
		['viewBox="10 20 300 75"', 300, 75],
		['width="2in" height="25.4mm"', 192, 96],
		['width="90pt" viewBox="0 0 300 75"', 120, 30],
	])(
		'reads intrinsic dimensions from %s',
		async (attributes, width, height) => {
			const renderer = new api.Renderer();
			expect(
				await renderer.getSvgDimensions(
					`<svg xmlns="http://www.w3.org/2000/svg" ${attributes}/>`,
				),
			).toEqual({ width, height });
		},
	);

	it('loads file paths, file URLs, and data URLs', async () => {
		const renderer = new api.Renderer();
		for (const resource of [
			fixture.pathname,
			fixture.href,
			`data:image/svg+xml;base64,${Buffer.from(source).toString('base64')}`,
		]) {
			expect(await renderer.getSvgDimensions(resource)).toEqual({
				width: 240,
				height: 120,
			});
		}
	});

	it('reuses HTTP resources and retries a failed load', async () => {
		let requests = 0;
		const server = createServer((_request, response) => {
			requests++;
			response.writeHead(requests === 1 ? 503 : 200, {
				'Content-Type': 'image/svg+xml',
			});
			response.end(source);
		});
		await new Promise<void>((resolve) =>
			server.listen(0, '127.0.0.1', resolve),
		);
		try {
			const address = server.address();
			if (typeof address !== 'object' || !address)
				throw new Error('No server address');
			const url = `http://127.0.0.1:${address.port}/vector.svg`;
			const renderer = new api.Renderer();
			await expect(renderer.getSvgDimensions(url)).rejects.toThrow('503');
			expect(await renderer.getSvgDimensions(url)).toEqual({
				width: 240,
				height: 120,
			});
			expect(await renderer.getSvgDimensions(url)).toEqual({
				width: 240,
				height: 120,
			});
			expect(requests).toBe(2);
		} finally {
			await new Promise<void>((resolve, reject) =>
				server.close((error) => (error ? reject(error) : resolve())),
			);
		}
	});

	it.each([
		'<html/>',
		'<svg width="0" height="10"/>',
		'<svg width="100%" height="100%"/>',
		'<svg><g></svg>',
		'<svg width="240" height="120"><g></svg>',
	])('rejects invalid intrinsic sizing: %s', async (xml) => {
		const renderer = new api.Renderer();
		await expect(renderer.getSvgDimensions(xml)).rejects.toThrow();
	});
});

it('scales embedded jsPDF links with stretched SVG artwork', async () => {
	const renderer = new jspdf.Renderer();
	renderer.add(
		new Svg(source, {
			width: 120,
			height: 120,
			objectFit: 'fill',
			href: 'https://example.org/node',
		}),
	);
	const { annotations } = await firstPage(
		new Uint8Array(await renderPdf(renderer)),
	);
	const [left, , , top] = annotations.find(
		(a) => a.url === 'https://example.org/node',
	).rect;
	const circle = annotations.find(
		(a) => a.url === 'https://example.org/inside-svg',
	);
	// The circle spans x=162..214, y=19..71. Only its width is halved.
	expect(circle.rect).toEqual(
		[left + 81, top - 71, left + 107, top - 19].map((n) => expect.closeTo(n)),
	);
});

it('reports skipped external SVG images without failing the PDF', async () => {
	const renderer = new jspdf.Renderer();
	renderer.add(
		new Svg(
			'<svg><image href="https://example.org/x.png" width="20" height="10"/></svg>',
		),
	);
	const { pdf, diagnostics } = await renderer.toArrayBuffer();
	expect(pdf).not.toBeNull();
	expect(diagnostics.warnings).toContainEqual({
		code: 'svg-warning',
		message: 'External image skipped',
	});
});

it('reports malformed SVG during jsPDF rendering with fixed dimensions', async () => {
	const renderer = new jspdf.Renderer();
	renderer.add(new Svg('<svg><g></svg>', { width: 60, height: 30 }));
	const { pdf, diagnostics } = await renderer.toArrayBuffer();
	expect(pdf).toBeNull();
	expect(diagnostics.errors).toMatchObject([
		{
			code: 'render-failed',
			message: expect.stringContaining('Invalid SVG'),
		},
	]);
});

it.each([
	['jsPDF', jspdf],
	['Typst', typst],
] as const)(
	'%s embeds SVG vectors, text and node links without rasterizing',
	async (name, api) => {
		const renderer = new api.Renderer();
		renderer.add(
			new Svg(source, {
				width: 240,
				height: 'auto',
				href: 'https://example.org/node',
				alt: 'Vector artwork',
			}),
		);
		const task = getDocument({
			data: new Uint8Array(await renderPdf(renderer)),
		});
		try {
			const pdf = await task.promise;
			expect(pdf.numPages).toBe(1);
			const page = await pdf.getPage(1);
			const operations = await page.getOperatorList();
			expect(operations.fnArray).toContain(OPS.constructPath);
			expect(operations.fnArray).toContain(OPS.clip);
			if (name === 'jsPDF')
				expect(operations.fnArray).toContain(OPS.shadingFill);
			expect(operations.fnArray).not.toContain(OPS.paintImageXObject);
			expect(
				(await page.getTextContent()).items.flatMap((item) =>
					'str' in item ? [item.str] : [],
				),
			).toContain('SVG label');
			expect(
				(await page.getAnnotations()).map((annotation) => annotation.url),
			).toContain('https://example.org/node');
			if (name === 'Typst')
				expect(JSON.stringify(await page.getStructTree())).toContain(
					'Vector artwork',
				);
		} finally {
			await task.destroy();
		}
	},
);
