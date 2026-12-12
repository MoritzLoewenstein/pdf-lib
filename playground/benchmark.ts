import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import * as jspdf from '#jspdf';
import * as typst from '#typst';
import type { PdfTestEngine, Renderer } from './cases/types.ts';

const pages = 10;
const workloads = [
	'text',
	'rich text',
	'tables',
	'nested layout',
	'images',
] as const;
const logo = fileURLToPath(new URL('../images/logo.png', import.meta.url));
const observation =
	'The field team recorded slope, drainage, vegetation, and access from the north. Repeat visits show how seasonal water and changing light affect the route.';

async function benchmark<R extends Renderer>(
	name: string,
	{
		Renderer,
		Column,
		Row,
		Text,
		Delta,
		Table,
		TableCell,
		Image,
		PageBreak,
	}: PdfTestEngine<R>,
	workload: (typeof workloads)[number],
	prose = observation,
) {
	const before = process.memoryUsage();
	const start = performance.now();
	const renderer = new Renderer();
	for (let page = 1; page <= pages; page++) {
		if (page > 1) renderer.addNode(new PageBreak(renderer));
		const sheet = new Column(renderer, { width: renderer.contentWidth });
		sheet.addNode(
			new Text(renderer, `Landscape survey ${page}`, { fontSize: 20 }),
		);
		switch (workload) {
			case 'text':
				sheet.addNode(
					new Text(renderer, `${prose} `.repeat(16), { fontSize: 11 }),
				);
				break;
			case 'rich text':
				sheet.addNode(
					new Delta(
						renderer,
						Array.from({ length: 10 }, (_, i) => [
							{ insert: `Sector ${i + 1}: `, attributes: { bold: true } },
							{ insert: observation },
							{ insert: ' Reviewed.\n', attributes: { italic: true } },
						]).flat(),
						{ fontSize: 11 },
					),
				);
				break;
			case 'tables': {
				const cells = Array.from({ length: 20 }, (_, i) => [
					new TableCell(`Sector ${i + 1}`),
					new TableCell('North access'),
					new TableCell(`${page * 20 + i} m`),
				]).flat();
				sheet.addNode(
					new Table(renderer, cells, {
						gridTemplateColumns: ['1fr', '2fr', '1fr'],
						cell: { padding: 4 },
					}),
				);
				break;
			}
			case 'nested layout':
				for (let i = 0; i < 6; i++) {
					const row = new Row(renderer, {
						width: 510,
						columnGap: 10,
						alignItems: 'flex-start',
					});
					for (const side of ['North', 'South']) {
						const card = new Column(renderer, { width: 250, padding: 6 });
						card.addNode(
							new Text(renderer, `${side} ${i + 1}`, { fontWeight: 'bold' }),
						);
						card.addNode(new Text(renderer, observation, { fontSize: 10 }));
						row.addNode(card);
					}
					sheet.addNode(row);
				}
				break;
			case 'images':
				for (let i = 0; i < 12; i++) {
					sheet.addNode(
						new Image(renderer, logo, {
							width: 304,
							height: 'auto',
							type: 'PNG',
						}),
					);
				}
		}
		renderer.addNode(sheet);
	}
	const built = performance.now();
	const { pdf, diagnostics } = await renderer.toArrayBuffer();
	const end = performance.now();
	const after = process.memoryUsage();
	assert(pdf, JSON.stringify(diagnostics.errors));
	const bytes = pdf.byteLength;
	const task = getDocument({ data: new Uint8Array(pdf) });
	try {
		assert.equal((await task.promise).numPages, pages, `${name} ${workload}`);
	} finally {
		await task.destroy();
	}
	console.log(
		`${name} / ${workload}: ${pages} pages, ${bytes} bytes, ${(built - start).toFixed(1)} ms build, ${(end - built).toFixed(1)} ms render, RSS change ${((after.rss - before.rss) / 2 ** 20).toFixed(1)} MiB, heap change ${((after.heapUsed - before.heapUsed) / 2 ** 20).toFixed(1)} MiB`,
	);
}

for (const workload of workloads) await benchmark('jsPDF', jspdf, workload);
// Separate compiler startup, new content, and an exact repeat of the same source.
await benchmark(
	'Typst cold',
	typst,
	'text',
	observation.replace('north', 'south'),
);
await benchmark('Typst warm', typst, 'text');
await benchmark('Typst repeat', typst, 'text');
for (const workload of workloads.slice(1))
	await benchmark('Typst warm', typst, workload);
