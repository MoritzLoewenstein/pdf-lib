import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { assert, expect, it } from 'vitest';
import { Column, PageBreak, Row, Text } from '../index.ts';
import * as jspdf from '../jspdf.ts';
import * as typst from '../typst.ts';
import { renderPdf } from './render-pdf.ts';

const cases: {
	name: string;
	nodes: (string | boolean)[];
	pages: string[][];
}[] = [
	{ name: 'empty', nodes: [], pages: [[]] },
	{ name: 'weak only', nodes: [true], pages: [[]] },
	{ name: 'leading weak', nodes: [true, 'A'], pages: [['A']] },
	{ name: 'trailing weak', nodes: ['A', true], pages: [['A']] },
	{ name: 'between siblings', nodes: ['A', true, 'B'], pages: [['A'], ['B']] },
	{
		name: 'repeated weak',
		nodes: [true, true, 'A', true, true, 'B', true, true],
		pages: [['A'], ['B']],
	},
	{ name: 'strong only', nodes: [false], pages: [[], []] },
	{ name: 'leading strong', nodes: [false, 'A'], pages: [[], ['A']] },
	{ name: 'trailing strong', nodes: ['A', false], pages: [['A'], []] },
	{
		name: 'repeated strong',
		nodes: ['A', false, false, 'B'],
		pages: [['A'], [], ['B']],
	},
	{
		name: 'weak after strong',
		nodes: ['A', false, true, 'B', true],
		pages: [['A'], ['B']],
	},
	{
		name: 'strong after weak',
		nodes: ['A', true, false, 'B'],
		pages: [['A'], ['B']],
	},
	{
		name: 'weak after full page',
		nodes: ['Full', true, 'B'],
		pages: [['Full'], ['B']],
	},
	{
		name: 'strong after full page',
		nodes: ['Full', false, 'B'],
		pages: [['Full'], ['B']],
	},
	{
		name: 'weak after overflow',
		nodes: ['Full', 'A', true, 'B'],
		pages: [['Full'], ['A'], ['B']],
	},
];

for (const [backend, engine] of [
	['jsPDF', jspdf],
	['Typst', typst],
] as const) {
	for (const depth of [0, 1, 2]) {
		it(`${backend} PageBreak page counts and placement at nesting depth ${depth}`, async () => {
			for (const scenario of cases) {
				const renderer = new engine.Renderer({ marginTop: 0, marginBottom: 0 });
				let parent: typeof renderer | Column = renderer;
				if (depth) {
					const column = new Column({
						breakInside: 'auto',
						width: 200,
					});
					parent.addNode(column);
					parent = column;
				}
				for (const token of scenario.nodes) {
					const node =
						typeof token === 'boolean'
							? new PageBreak(token ? {} : { skipIfEmpty: false })
							: new Text(token, {
									width: 180,
									height:
										token === 'Full'
											? renderer.doc.internal.pageSize.height
											: undefined,
								});
					parent.addNode(
						depth === 2
							? new Column({
									breakInside: 'auto',
									width: 200,
								}).addNode(node)
							: node,
					);
				}
				const { pdf: buffer, diagnostics } = await renderer.toArrayBuffer();
				assert(buffer, JSON.stringify(diagnostics.errors));
				const task = getDocument({ data: new Uint8Array(buffer) });
				try {
					const pdf = await task.promise;
					const pages: string[][] = [];
					for (let i = 1; i <= pdf.numPages; i++) {
						const { items } = await (await pdf.getPage(i)).getTextContent();
						pages.push(
							items.flatMap((item) =>
								'str' in item && item.str.trim() ? [item.str] : [],
							),
						);
					}
					expect(pages, scenario.name).toEqual(scenario.pages);
				} finally {
					await task.destroy();
				}
				if (scenario.nodes.length)
					expect(diagnostics.warnings, scenario.name).toEqual([]);
			}
		}, 60000);
	}

	it(`${backend} PageBreak resets sibling margins and keeps decorations on intentional blank pages`, async () => {
		const renderer = new engine.Renderer();
		renderer.setHeader(new Text('Header'));
		renderer.setFooter(
			({
				pageNumber,
				totalPages,
			}: {
				pageNumber: number;
				totalPages: number;
			}) => new Text(`Footer ${pageNumber}/${totalPages}`),
		);
		renderer.addNode(
			new Column({
				breakInside: 'auto',
				width: 220,
				paddingTop: 7,
				paddingBottom: 7,
			}).addNodes([
				new Text('A', { marginBottom: 170 }),
				new PageBreak(),
				new PageBreak({ skipIfEmpty: false }),
				new PageBreak({ skipIfEmpty: false }),
				new Text('B', { marginTop: 130 }),
				new PageBreak(),
			]),
		);
		const task = getDocument({
			data: new Uint8Array(await renderPdf(renderer)),
		});
		try {
			const pdf = await task.promise;
			expect(pdf.numPages).toBe(3);
			const positions: number[] = [];
			for (let i = 1; i <= 3; i++) {
				const { items } = await (await pdf.getPage(i)).getTextContent();
				const text = items.flatMap((item) =>
					'str' in item && item.str.trim() ? [item] : [],
				);
				expect(text.map((item) => item.str)).toEqual([
					'Header',
					...(i === 1 ? ['A'] : i === 3 ? ['B'] : []),
					`Footer ${i}/3`,
				]);
				const body = text.find((item) => item.str === 'A' || item.str === 'B');
				if (body) positions.push(body.transform[5]);
			}
			expect(positions[1]).toBeCloseTo(positions[0], 2);
		} finally {
			await task.destroy();
		}
	});

	it(`${backend} PageBreak separates end-of-document content`, async () => {
		const renderer = new engine.Renderer();
		renderer.addNode(new Text('Body'));
		renderer.addNode(new PageBreak());
		renderer.setEndOfDocument(new Text('End'));
		const task = getDocument({
			data: new Uint8Array(await renderPdf(renderer)),
		});
		try {
			const pdf = await task.promise;
			expect(pdf.numPages).toBe(2);
			for (const [i, expected] of [
				[1, 'Body'],
				[2, 'End'],
			] as const) {
				const { items } = await (await pdf.getPage(i)).getTextContent();
				expect(
					items.flatMap((item) =>
						'str' in item && item.str.trim() ? [item.str] : [],
					),
				).toEqual([expected]);
			}
		} finally {
			await task.destroy();
		}
	});

	it(`${backend} collapses weak breaks across column boundaries`, async () => {
		const renderer = new engine.Renderer();
		renderer.addNode(new Text('A'));
		renderer.addNode(new PageBreak());
		renderer.addNode(
			new Column({ breakInside: 'auto' }).addNodes([
				new PageBreak({ skipIfEmpty: false }),
				new Text('B'),
			]),
		);
		const task = getDocument({
			data: new Uint8Array(await renderPdf(renderer)),
		});
		try {
			const pdf = await task.promise;
			expect(pdf.numPages).toBe(2);
			for (const [i, expected] of [
				[1, 'A'],
				[2, 'B'],
			] as const) {
				const { items } = await (await pdf.getPage(i)).getTextContent();
				expect(
					items.flatMap((item) =>
						'str' in item && item.str.trim() ? [item.str] : [],
					),
				).toEqual([expected]);
			}
		} finally {
			await task.destroy();
		}
	});

	it(`${backend} PageBreak composes with explicit pages`, async () => {
		for (const [sequence, expected] of [
			['wp', [['Page']]],
			['pw', [['Page']]],
			['pwwp', [['Page'], ['Page']]],
			['sp', [[], ['Page']]],
			['ps', [['Page'], [], []]],
			['psp', [['Page'], [], ['Page']]],
		] as const) {
			for (const nested of [false, true]) {
				const renderer = new engine.Renderer();
				for (const token of sequence) {
					if (token === 'p') renderer.addPage(new Text('Page'));
					else {
						const marker = new PageBreak({
							skipIfEmpty: token === 'w',
						});
						renderer.addNode(
							nested
								? new Column({
										breakInside: 'auto',
									}).addNode(marker)
								: marker,
						);
					}
				}
				const task = getDocument({
					data: new Uint8Array(await renderPdf(renderer)),
				});
				try {
					const pdf = await task.promise;
					const pages: string[][] = [];
					for (let i = 1; i <= pdf.numPages; i++) {
						const { items } = await (await pdf.getPage(i)).getTextContent();
						pages.push(
							items.flatMap((item) =>
								'str' in item && item.str.trim() ? [item.str] : [],
							),
						);
					}
					expect(pages, `${sequence}, nested=${nested}`).toEqual(expected);
				} finally {
					await task.destroy();
				}
			}
		}
	});

	for (const kind of [
		'Column',
		'Row',
		'auto Row',
		'fixed column',
		'opaque ancestor',
		'explicit',
		'header',
		'footer',
		'end',
	] as const) {
		it(`${backend} rejects PageBreak inside ${kind}`, async () => {
			const renderer = new engine.Renderer();
			renderer.addNode(new Text('Body'));
			const marker = new PageBreak();
			const column = new Column({
				breakInside: 'auto',
				width: 220,
				height: kind === 'fixed column' ? 80 : undefined,
			}).addNode(marker);
			if (kind === 'explicit') renderer.addPage(column);
			else if (kind === 'header') renderer.setHeader(column);
			else if (kind === 'footer') renderer.setFooter(column);
			else if (kind === 'end') renderer.setEndOfDocument(column);
			else if (kind === 'fixed column') {
				renderer.addNode(column);
			} else if (kind === 'opaque ancestor') {
				renderer.addNode(
					new Column({
						breakInside: 'avoid',
					}).addNode(column),
				);
			} else {
				const Container = kind === 'Column' ? Column : Row;
				renderer.addNode(
					new Container({
						breakInside: kind === 'auto Row' ? 'auto' : 'avoid',
					}).addNode(marker),
				);
			}
			const { pdf, diagnostics } = await renderer.toArrayBuffer();
			expect(pdf).toBeNull();
			expect(diagnostics.errors).toContainEqual(
				expect.objectContaining({ code: 'invalid-page-break' }),
			);
		});
	}
}
