import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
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
	Ref,
	Row,
	Table,
	Text,
} from '../index.ts';
import * as typstDirect from '../typst-direct.ts';
import type { PdfTestEngine } from './cases/types.ts';

const pages = 10;
const noCache = process.argv.includes('--no-cache');
const unique = process.argv.includes('--unique');
const typography = unique || process.argv.includes('--typography');
const backgrounds = process.argv.includes('--backgrounds');
const logo = fileURLToPath(new URL('../images/logo.png', import.meta.url));
const cellStyles = {
	tables: {},
	'cells color': { backgroundColor: '#eefedd' },
	'cells cover': {
		backgroundImage: logo,
		backgroundSize: 'cover',
		backgroundPosition: 'center',
		backgroundRepeat: 'no-repeat',
	},
	'cells repeat': { backgroundImage: logo, backgroundSize: '10pt 10pt' },
} as const;
const backgroundCases = [
	'color',
	'page',
	'cover',
	'contain',
	'repeat-x',
	'repeat',
	'dense',
	'tables',
	'cells color',
	'cells cover',
	'cells repeat',
] as const;
const workloads = backgrounds
	? backgroundCases
	: typography
		? (['labels', 'tracking', 'nowrap', 'clamp', 'fixed height'] as const)
		: ([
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
			] as const);
const observation =
	'The field team recorded slope, drainage, vegetation, and access from the north. Repeat visits show how seasonal water and changing light affect the route.';

async function measure(
	name: string,
	{ Renderer }: PdfTestEngine,
	workload: (typeof workloads)[number],
	prose = observation,
	revision = '',
) {
	const before = process.memoryUsage();
	const start = performance.now();
	const options = backgrounds
		? {
				size: [500, 700] as const,
				margin: 20,
				backgroundImage: workload === 'page' ? logo : null,
			}
		: {};
	const renderer = new Renderer(options);
	if (workload === 'dynamic footers') {
		renderer.setFooter(new Text(['Survey ', Ref.page(), ' of ', Ref.pages()]));
	}
	for (let page = 1; page <= pages; page++) {
		if (workload === 'dynamic footers') {
			renderer.addPage(new Text(`Station ${page}: ${prose}`), {
				size: [page % 2 ? 540 : 720, 760],
			});
			continue;
		}
		if (page > 1) renderer.add(new PageBreak());
		if (backgrounds && workload !== 'text' && !(workload in cellStyles)) {
			const fit = workload === 'cover' || workload === 'contain';
			for (let i = 0; i < 10; i++)
				renderer.add(
					new Text(`Card ${page}.${i} ${prose}`, {
						width: 440,
						height: 60,
						padding: 5,
						backgroundColor: '#eefedd',
						backgroundImage:
							workload === 'color' || workload === 'page' ? null : logo,
						backgroundSize: fit
							? workload
							: workload === 'dense'
								? '10pt 10pt'
								: '40pt 20pt',
						backgroundPosition: fit ? 'center' : '0% 0%',
						backgroundRepeat: fit
							? 'no-repeat'
							: workload === 'repeat-x'
								? 'repeat-x'
								: 'repeat',
					}),
				);
			continue;
		}
		const sheet = new Column({ width: renderer.contentWidth });
		sheet.add(
			new Text(`Landscape survey ${page}${revision}`, { fontSize: 20 }),
		);
		switch (workload) {
			case 'labels':
			case 'tracking':
			case 'nowrap':
			case 'clamp':
			case 'fixed height': {
				const styles = {
					labels: {},
					tracking: { letterSpacing: 0.5, textTransform: 'uppercase' },
					nowrap: { whiteSpace: 'nowrap', textOverflow: 'ellipsis' },
					clamp: { lineClamp: 2, textOverflow: 'ellipsis' },
					'fixed height': { height: 28, textOverflow: 'ellipsis' },
				} as const;
				for (let i = 0; i < 10; i++) {
					// Keep word lengths and punctuation, but vary every word group
					// so reuse within one document cannot hide shaping costs.
					const description = unique
						? prose.replace(
								/[a-zA-Z]{2,}/g,
								(word) =>
									word.slice(0, -2) + String.fromCharCode(97 + page, 97 + i),
							)
						: prose;
					sheet.add(
						new Text(`Station ${page}.${i}: ${description}`, {
							width: 320,
							fontSize: 10,
							...styles[workload],
						}),
					);
				}
				break;
			}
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
			case 'tables':
			case 'cells color':
			case 'cells cover':
			case 'cells repeat': {
				const cells = Array.from({ length: 20 }, (_, i) => [
					new Cell(`Sector ${i + 1}`),
					new Cell(backgrounds ? `North access ${prose}` : 'North access'),
					new Cell(`${page * 20 + i} m`),
				]).flat();
				sheet.add(
					new Table(cells, {
						gridTemplateColumns: ['1fr', '2fr', '1fr'],
						cell: { padding: 4, ...cellStyles[workload] },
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
	const { pdf, diagnostics, metrics } = await renderer.toArrayBuffer();
	const end = performance.now();
	const after = process.memoryUsage();
	assert(pdf, JSON.stringify(diagnostics.errors));
	// The first sample starts in a fresh process. Clear after each export,
	// outside the timer, including warmups and immediate repeats.
	if (noCache && Renderer !== jspdf.Renderer) {
		const wasm =
			Renderer === typstDirect.Renderer
				? await import('../typst/wasm/pkg/direct.js')
				: await import('../typst/wasm/pkg/compiler.js');
		wasm.clear_layout_cache();
	}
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
	return {
		pages: expectedPages,
		bytes,
		build: built - start,
		render: end - built,
		compiler: metrics.typstCompilerMs ?? 0,
		export: metrics.typstExportMs ?? 0,
		rss: (after.rss - before.rss) / 2 ** 20,
		heap: (after.heapUsed - before.heapUsed) / 2 ** 20,
	};
}

type Sample = Awaited<ReturnType<typeof measure>>;
const roundsPerProcess = typography || backgrounds ? workloads.length : 4;
const warmups = 2;

async function run(name: string, offset: number) {
	assert(name === 'jsPDF' || name === 'Typst' || name === 'Typst Direct');
	const engine =
		name === 'jsPDF' ? jspdf : name === 'Typst Direct' ? typstDirect : typst;
	const cold =
		engine !== jspdf
			? await measure(
					name,
					engine,
					'text',
					observation.replace('north', 'south'),
				)
			: undefined;
	const rounds = [];
	for (let round = -warmups; round < roundsPerProcess; round++) {
		const samples: Record<string, Sample> = {};
		let repeat: Sample | undefined;
		let total = 0;
		// Each workload occupies every position once across the measured rounds.
		// Only the explicit repeat renders the same document back to back.
		for (let i = 0; i < workloads.length; i++) {
			const workload =
				workloads[(i + offset + round + workloads.length) % workloads.length];
			// Vary the labels so cached Typst layouts don't hide truncation costs.
			const sample = await measure(
				name,
				engine,
				workload,
				backgrounds
					? `round ${round + warmups}.${i}`
					: typography
						? `${round + warmups}: ${observation}`
						: observation,
			);
			samples[workload] = sample;
			total += sample.render;
			if (engine !== jspdf && workload === 'text')
				repeat = await measure(name, engine, workload);
		}
		if (round >= 0) rounds.push({ samples, repeat, total });
	}
	return { cold, rounds };
}

function median(values: number[]) {
	const sorted = values.sort((a, b) => a - b);
	const mid = Math.floor(sorted.length / 2);
	return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function timing(times: number[]) {
	const ms = median(times);
	const mad = median(times.map((t) => Math.abs(t - ms)));
	return `${ms.toFixed(2)} ms render, MAD ${((100 * mad) / ms).toFixed(1)}% (n=${times.length})`;
}

function report(label: string, samples: Sample[]) {
	const value = (key: keyof Sample) => median(samples.map((s) => s[key]));
	console.log(
		`${label}: ${samples[0].pages} pages, ${value('bytes')} bytes, ${value('build').toFixed(2)} ms build, ${timing(samples.map((s) => s.render))}, RSS change ${value('rss').toFixed(1)} MiB, heap change ${value('heap').toFixed(1)} MiB`,
	);
}

function benchmark() {
	type Run = Awaited<ReturnType<typeof run>>;
	const results: Record<string, Run[]> = {
		jsPDF: [],
		Typst: [],
		'Typst Direct': [],
	};
	const engines = Object.keys(results);
	for (let offset = 0; offset < workloads.length; offset += roundsPerProcess) {
		for (const name of engines) {
			const json = execFileSync(
				process.execPath,
				[import.meta.filename, name, String(offset), ...process.argv.slice(2)],
				{ encoding: 'utf8' },
			);
			results[name].push(JSON.parse(json));
		}
		engines.reverse();
	}
	for (const [name, runs] of Object.entries(results)) {
		const rounds = runs.flatMap((r) => r.rounds);
		const label =
			name === 'jsPDF' ? name : `${name} ${noCache ? 'uncached' : 'warm'}`;
		if (name !== 'jsPDF' && !typography && !backgrounds) {
			report(
				`${name} cold / text`,
				runs.flatMap((r) => r.cold ?? []),
			);
			report(
				`${name} repeat / text`,
				rounds.flatMap((r) => r.repeat ?? []),
			);
		}
		for (const workload of workloads)
			report(
				`${label} / ${workload}`,
				rounds.map((r) => r.samples[workload]),
			);
		console.log(`${label} total: ${timing(rounds.map((r) => r.total))}`);
	}
	const output = new URL('./output/', import.meta.url);
	mkdirSync(output, { recursive: true });
	const suite = backgrounds
		? '-backgrounds'
		: unique
			? '-unique'
			: typography
				? '-typography'
				: '';
	writeFileSync(
		new URL(`benchmark${suite}${noCache ? '-no-cache' : ''}.json`, output),
		JSON.stringify(
			{ node: process.versions.node, warmups, noCache, results },
			null,
			2,
		),
	);
}

async function compareDirect() {
	for (const workload of workloads) {
		const samples = { source: [] as Sample[], direct: [] as Sample[] };
		for (let i = -warmups; i < 15; i++) {
			// Alternate order and change the text to avoid measuring cached documents.
			for (const direct of [i % 2 === 0, i % 2 !== 0]) {
				const name = direct ? 'direct' : 'source';
				const sample = await measure(
					name,
					direct ? typstDirect : typst,
					workload,
					backgrounds
						? `round ${i + warmups}`
						: `${i + warmups}: ${observation}`,
					` / ${i + warmups}`,
				);
				if (i >= 0) samples[name].push(sample);
			}
		}
		for (const [name, results] of Object.entries(samples))
			report(`${name} / ${workload}`, results);
	}
}

if (process.argv[2] === '--direct') await compareDirect();
else if (process.argv[2] && !process.argv[2].startsWith('--'))
	console.log(
		JSON.stringify(await run(process.argv[2], Number(process.argv[3]))),
	);
else benchmark();
