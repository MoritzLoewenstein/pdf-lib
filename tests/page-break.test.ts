import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { expect, it, vi } from 'vitest';
import * as jspdf from '../index.ts';
import * as typst from '../typst.ts';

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
			const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
			try {
				for (const scenario of cases) {
					warn.mockClear();
					const renderer = new engine.Renderer({ insetTop: 0, insetBottom: 0 });
					let parent:
						| typeof renderer
						| InstanceType<typeof engine.SplittableColumn> = renderer;
					if (depth) {
						const column = new engine.SplittableColumn(renderer as never, {
							width: 200,
						});
						parent.addNode(column as never);
						parent = column;
					}
					for (const token of scenario.nodes) {
						const node =
							typeof token === 'boolean'
								? new engine.PageBreak(
										renderer as never,
										token ? {} : { skipIfEmpty: false },
									)
								: new engine.Text(renderer as never, token, {
										width: 180,
										fixedHeight:
											token === 'Full'
												? renderer.doc.internal.pageSize.height
												: undefined,
									});
						parent.addNode(
							(depth === 2
								? new engine.SplittableColumn(renderer as never, {
										width: 200,
									}).addNode(node as never)
								: node) as never,
						);
					}
					const task = getDocument({
						data: new Uint8Array(await renderer.toArrayBuffer()),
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
						expect(pages, scenario.name).toEqual(scenario.pages);
					} finally {
						await task.destroy();
					}
					if (scenario.nodes.length)
						expect(warn, scenario.name).not.toHaveBeenCalled();
				}
			} finally {
				warn.mockRestore();
			}
		}, 60000);
	}

	it(`${backend} PageBreak resets sibling margins and keeps decorations on intentional blank pages`, async () => {
		const renderer = new engine.Renderer();
		renderer.setHeader(new engine.Text(renderer as never, 'Header') as never);
		renderer.setFooter(
			({ pageNumber, totalPages }) =>
				new engine.Text(
					renderer as never,
					`Footer ${pageNumber}/${totalPages}`,
				) as never,
		);
		renderer.addNode(
			new engine.SplittableColumn(renderer as never, {
				width: 220,
				paddingY: 7,
			}).addNodes([
				new engine.Text(renderer as never, 'A', { marginBottom: 170 }),
				new engine.PageBreak(renderer as never),
				new engine.PageBreak(renderer as never, { skipIfEmpty: false }),
				new engine.PageBreak(renderer as never, { skipIfEmpty: false }),
				new engine.Text(renderer as never, 'B', { marginTop: 130 }),
				new engine.PageBreak(renderer as never),
			] as never[]) as never,
		);
		const task = getDocument({
			data: new Uint8Array(await renderer.toArrayBuffer()),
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
		renderer.addNode(new engine.Text(renderer as never, 'Body') as never);
		renderer.addNode(new engine.PageBreak(renderer as never) as never);
		renderer.setEndOfDocument(
			new engine.Text(renderer as never, 'End') as never,
		);
		const task = getDocument({
			data: new Uint8Array(await renderer.toArrayBuffer()),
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
		renderer.addNode(new engine.Text(renderer as never, 'A') as never);
		renderer.addNode(new engine.PageBreak(renderer as never) as never);
		renderer.addNode(
			new engine.SplittableColumn(renderer as never).addNodes([
				new engine.PageBreak(renderer as never, { skipIfEmpty: false }),
				new engine.Text(renderer as never, 'B'),
			] as never[]) as never,
		);
		const task = getDocument({
			data: new Uint8Array(await renderer.toArrayBuffer()),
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
					if (token === 'p')
						renderer.addPage(
							new engine.Text(renderer as never, 'Page') as never,
						);
					else {
						const marker = new engine.PageBreak(renderer as never, {
							skipIfEmpty: token === 'w',
						});
						renderer.addNode(
							(nested
								? new engine.SplittableColumn(renderer as never).addNode(
										marker as never,
									)
								: marker) as never,
						);
					}
				}
				const task = getDocument({
					data: new Uint8Array(await renderer.toArrayBuffer()),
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
		'SplittableRow',
		'fixed column',
		'opaque ancestor',
		'explicit',
		'header',
		'footer',
		'end',
	] as const) {
		it(`${backend} rejects PageBreak inside ${kind}`, async () => {
			const renderer = new engine.Renderer();
			renderer.addNode(new engine.Text(renderer as never, 'Body') as never);
			const marker = new engine.PageBreak(renderer as never);
			const column = new engine.SplittableColumn(renderer as never, {
				width: 220,
			}).addNode(marker as never);
			if (kind === 'explicit') renderer.addPage(column as never);
			else if (kind === 'header') renderer.setHeader(column as never);
			else if (kind === 'footer') renderer.setFooter(column as never);
			else if (kind === 'end') renderer.setEndOfDocument(column as never);
			else if (kind === 'fixed column') {
				column.fixedHeight = 30;
				renderer.addNode(column as never);
			} else if (kind === 'opaque ancestor') {
				renderer.addNode(
					new engine.Column(renderer as never).addNode(
						column as never,
					) as never,
				);
			} else
				renderer.addNode(
					new engine[kind](renderer as never).addNode(marker as never) as never,
				);
			await expect(renderer.toArrayBuffer()).rejects.toThrow(/PageBreak/);
		});
	}
}
