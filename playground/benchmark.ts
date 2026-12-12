import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import * as jspdf from '#jspdf';
import * as typst from '#typst';
import {
	Cell,
	Column,
	Delta,
	Grid,
	Image,
	Node,
	PageBreak,
	Row,
	Table,
	Text,
} from '../index.ts';
import type { PdfTestEngine } from './cases/types.ts';

const pages = 10;
const workloads = [
	'text',
	'rich text',
	'tables',
	'nested layout',
	'intrinsic flex',
	'vertical flex',
	'wrapped cards',
	'flex pagination',
	'images',
	'node grid',
	'node grid (unique)',
	'dynamic footers',
] as const;
const logo = fileURLToPath(new URL('../images/logo.png', import.meta.url));
const observation =
	'The field team recorded slope, drainage, vegetation, and access from the north. Repeat visits show how seasonal water and changing light affect the route.';

async function benchmark(
	name: string,
	{ Renderer }: PdfTestEngine,
	workload: (typeof workloads)[number],
	prose = observation,
) {
	const before = process.memoryUsage();
	const start = performance.now();
	const renderer = new Renderer();
	if (workload === 'dynamic footers') {
		renderer.setFooter(
			({ pageNumber, totalPages }) =>
				new Text(`Survey ${pageNumber} of ${totalPages}`),
		);
	}
	for (let page = 1; page <= pages; page++) {
		if (workload === 'dynamic footers') {
			renderer.addPage(new Text(`Station ${page}: ${prose}`), {
				size: [page % 2 ? 540 : 720, 760],
			});
			continue;
		}
		if (page > 1) renderer.add(new PageBreak());
		const sheet = new Column({ width: renderer.contentWidth });
		sheet.add(new Text(`Landscape survey ${page}`, { fontSize: 20 }));
		switch (workload) {
			case 'text':
				sheet.add(new Text(`${prose} `.repeat(16), { fontSize: 11 }));
				break;
			case 'rich text':
				sheet.add(
					new Delta(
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
					new Cell(`Sector ${i + 1}`),
					new Cell('North access'),
					new Cell(`${page * 20 + i} m`),
				]).flat();
				sheet.add(
					new Table(cells, {
						gridTemplateColumns: ['1fr', '2fr', '1fr'],
						cell: { padding: 4 },
					}),
				);
				break;
			}
			case 'nested layout':
				for (let i = 0; i < 6; i++) {
					const row = new Row({
						width: 510,
						columnGap: 10,
						alignItems: 'start',
					});
					for (const side of ['North', 'South']) {
						const card = new Column({ flex: 1, padding: 6 });
						card.add(new Text(`${side} ${i + 1}`, { fontWeight: 'bold' }));
						card.add(new Text(observation, { fontSize: 10 }));
						row.add(card);
					}
					sheet.add(row);
				}
				break;
			case 'intrinsic flex':
				for (let i = 0; i < 10; i++)
					sheet.add(
						new Row(
							[
								new Text(`Sector ${page}.${i}`),
								new Text(observation, { flex: 1, fontSize: 10 }),
							],
							{ width: 510, gap: 10 },
						),
					);
				break;
			case 'vertical flex':
				for (let i = 0; i < 6; i++)
					sheet.add(
						new Column(
							[
								new Row([new Text(`Station ${i}`)], {
									flex: 1,
									alignItems: 'center',
								}),
								new Text('Reviewed', { flex: 2 }),
							],
							{ height: 100 },
						),
					);
				break;
			case 'wrapped cards':
				sheet.add(
					new Row(
						Array.from(
							{ length: 24 },
							(_, i) =>
								new Column([new Text(`Card ${i}`)], {
									flex: 1,
									flexBasis: 135,
									maxWidth: i % 3 ? 190 : 145,
									padding: 10,
								}),
						),
						{ width: 510, gap: 10, flexWrap: 'wrap' },
					),
				);
				break;
			case 'flex pagination':
				sheet.add(
					new Row(
						[
							new Column(
								[
									new Text(
										Array.from({ length: 70 }, (_, i) => `Reading ${i}`).join(
											'\n',
										),
										{ width: 300, fontSize: 12, flex: 1 },
									),
								],
								{ flex: 1 },
							),
						],
						{ width: 510 },
					),
				);
				break;
			case 'node grid':
			case 'node grid (unique)': {
				const cards = 24;
				const start = workload === 'node grid' ? 1 : (page - 1) * cards + 1;
				sheet.add(
					new Grid(
						Array.from(
							{ length: cards },
							(_, i) =>
								new Cell(
									new Column(
										[
											new Row(
												[
													new Text('Plot'),
													new Text(String(start + i), { fontWeight: 'bold' }),
												],
												{ width: 'fit-content', gap: 4 },
											),
											new Node({
												width: `${((i % 10) + 1) * 10}%`,
												height: 6,
												backgroundColor: '#006357',
											}),
										],
										{ gap: 4, padding: 6 },
									),
								),
						),
						{ gridTemplateColumns: ['1fr', '1fr', '1fr'], gap: 10 },
					),
				);
				break;
			}
			case 'images':
				for (let i = 0; i < 12; i++) {
					sheet.add(
						new Image(logo, {
							width: 304,
							height: 'auto',
						}),
					);
				}
		}
		renderer.add(sheet);
	}
	const built = performance.now();
	const { pdf, diagnostics } = await renderer.toArrayBuffer();
	const end = performance.now();
	const after = process.memoryUsage();
	assert(pdf, JSON.stringify(diagnostics.errors));
	const bytes = pdf.byteLength;
	const task = getDocument({ data: new Uint8Array(pdf) });
	const expectedPages = workload === 'flex pagination' ? pages * 2 : pages;
	try {
		assert.equal(
			(await task.promise).numPages,
			expectedPages,
			`${name} ${workload}`,
		);
	} finally {
		await task.destroy();
	}
	console.log(
		`${name} / ${workload}: ${expectedPages} pages, ${bytes} bytes, ${(built - start).toFixed(1)} ms build, ${(end - built).toFixed(1)} ms render, RSS change ${((after.rss - before.rss) / 2 ** 20).toFixed(1)} MiB, heap change ${((after.heapUsed - before.heapUsed) / 2 ** 20).toFixed(1)} MiB`,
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
