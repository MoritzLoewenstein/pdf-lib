import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import * as jspdf from '#jspdf';
import * as typst from '#typst';
import type { PdfTestEngine } from './cases/types.ts';

const photos = [
	'1472396961693-142e6e269027',
	'1464822759023-fed622ff2c3b',
	'1501785888041-af3ef285b470',
	'1470252649378-9c29740c9fa8',
	'1441974231531-c6227db76b6e',
	'1433086966358-54859d0ed716',
].map(
	(id) =>
		`https://images.unsplash.com/photo-${id}?w=480&h=300&fit=crop&fm=jpg&q=70`,
);

async function benchmark(name: string, engine: PdfTestEngine) {
	const { Renderer, Column, Row, Text, Image, PageBreak } = engine;
	const renderer = new Renderer();
	for (let page = 1; page <= 50; page++) {
		const sheet = new Column(renderer, {
			width: 510,
		});
		sheet.addNode(
			new Text(renderer, `Landscape survey ${page}`, {
				fontSize: 24,
				fontWeight: 'bold',
				marginBottom: 12,
			}),
		);
		for (let section = 0; section < 4; section++) {
			const row = new Row(renderer, {
				width: 510,
				columnGap: 10,
				fillHeight: false,
				marginBottom: 16,
			});
			row.addNode(
				new Text(renderer, `SECTOR ${section + 1}`, {
					width: 30,
					height: 125,
					textOrientation: 'bottom-to-top',
					backgroundColor: '#eeeeee',
				}),
			);
			row.addNode(
				new Image(
					renderer,
					photos[((page - 1) * 4 + section) % photos.length],
					{
						width: 200,
						height: 'auto',
						type: 'JPEG',
					},
				),
			);
			row.addNode(
				new Text(
					renderer,
					'The field team recorded slope, drainage, vegetation, and access from the north. Repeat visits show how seasonal water and changing light affect the route. Review each observation before selecting the final survey locations.',
					{ width: 260, fontSize: 12 },
				),
			);
			sheet.addNode(row);
		}
		renderer.addNode(sheet);
		if (page !== 50) renderer.addNode(new PageBreak(renderer));
	}

	// Time real image requests (including response bodies) without an artificial prefetch.
	const fetch = globalThis.fetch;
	let active = 0;
	let peak = 0;
	let requests = 0;
	let startOfBatch = 0;
	let networkMs = 0;
	globalThis.fetch = async (input, init) => {
		if (!String(input).startsWith('https://images.unsplash.com/'))
			return fetch(input, init);
		requests++;
		if (active++ === 0) startOfBatch = performance.now();
		peak = Math.max(peak, active);
		try {
			const response = await fetch(input, {
				signal: AbortSignal.timeout(30_000),
				...init,
			});
			const bytes = await response.arrayBuffer();
			assert(response.ok, `Unsplash returned ${response.status} for ${input}`);
			return new Response(bytes, { headers: response.headers });
		} finally {
			if (--active === 0) networkMs += performance.now() - startOfBatch;
		}
	};
	const start = performance.now();
	let buffer: ArrayBuffer;
	try {
		const { pdf, diagnostics } = await renderer.toArrayBuffer();
		assert(pdf, JSON.stringify(diagnostics.errors));
		buffer = pdf;
	} finally {
		globalThis.fetch = fetch;
	}
	const totalMs = performance.now() - start;
	const pdf = new Uint8Array(buffer);
	const task = getDocument({ data: pdf.slice() });
	try {
		assert.equal((await task.promise).numPages, 50);
	} finally {
		await task.destroy();
	}
	const path = `playground/output/benchmark-${name}.pdf`;
	await writeFile(path, pdf);
	console.log(
		`${name}: 50 pages, ${pdf.length} bytes, ${requests} requests (peak concurrency ${peak}), ${Math.round(networkMs)} ms network active, ${Math.round(totalMs - networkMs)} ms network idle, ${Math.round(totalMs)} ms total; ${path}`,
	);
}

await mkdir('playground/output', { recursive: true });
await benchmark('jspdf', jspdf);
await benchmark('typst', typst);
