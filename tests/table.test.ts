import { getDocument, OPS, Util } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { assert, expect, it } from 'vitest';
import { Cell, Column, Grid, Image, Node, Row, Table, Text } from '../index.ts';
import { Renderer as JsPdfRenderer } from '../jspdf.ts';
import type { RenderResult } from '../shared/layout-diagnostics.ts';
import type { RichText } from '../shared/rich-text.ts';
import type { CellDefaults, TableSettings } from '../shared/table.ts';
import type { ColumnSettings } from '../shared/types.ts';
import { Renderer as TypstRenderer } from '../typst.ts';

const row = (...cells: RichText[]) => cells;

const engines = ['jsPDF', 'Typst'] as const;

function renderTable(
	engine: (typeof engines)[number],
	rows: RichText[][],
	settings: TableSettings,
	filler = 0,
	grid = false,
) {
	return renderCells(
		engine,
		rows.flat().map((content) => new Cell(content)),
		settings,
		filler,
		grid,
	);
}

function renderCells(
	engine: (typeof engines)[number],
	cells: readonly Cell[],
	settings: TableSettings,
	filler = 0,
	grid = false,
	{
		language,
		columns = [],
		decoration,
		...cellDefaults
	}: CellDefaults & {
		language?: string;
		columns?: ColumnSettings[];
		decoration?: 'header' | 'footer';
	} = {},
) {
	const options = { marginTop: 0, marginBottom: 0, language, ...cellDefaults };
	const Renderer = engine === 'jsPDF' ? JsPdfRenderer : TypstRenderer;
	const renderer = new Renderer(options);
	const Layout = grid ? Grid : Table;
	if (filler) renderer.add(new Node({ minHeight: filler }));
	const node = columns.reduce<Node>(
		(child, column) => new Column(column).add(child),
		new Layout(cells, settings),
	);
	if (decoration === 'header') renderer.setHeader(node, { height: 50 });
	else if (decoration === 'footer') renderer.setFooter(node, { height: 50 });
	else renderer.add(node);
	return renderer.toArrayBuffer();
}

async function pdfPages(
	{ pdf: buffer, diagnostics }: RenderResult,
	readRules = false,
) {
	assert(buffer, JSON.stringify(diagnostics.errors));
	const task = getDocument({
		data: new Uint8Array(buffer),
		standardFontDataUrl: new URL(
			'../node_modules/pdfjs-dist/standard_fonts/',
			import.meta.url,
		).pathname,
	});
	try {
		const pdf = await task.promise;
		return await Promise.all(
			Array.from({ length: pdf.numPages }, async (_, i) => {
				const page = await pdf.getPage(i + 1);
				const items = (await page.getTextContent()).items.flatMap((item) =>
					'str' in item && item.str.trim() ? [item] : [],
				);
				const horizontalRules: number[][] = [];
				const verticalRules: number[][] = [];
				if (readRules) {
					const { fnArray, argsArray } = await page.getOperatorList();
					let matrix = [1, 0, 0, 1, 0, 0];
					const stack: number[][] = [];
					for (const [i, op] of fnArray.entries()) {
						const args = argsArray[i];
						if (op === OPS.save) stack.push(matrix);
						else if (op === OPS.restore) matrix = stack.pop() ?? matrix;
						else if (op === OPS.transform)
							matrix = Util.transform(matrix, args);
						else if (op === OPS.constructPath && args[0] === OPS.stroke) {
							const bounds = [Infinity, Infinity, -Infinity, -Infinity];
							Util.axialAlignedBoundingBox(args[2], matrix, bounds);
							const [left, bottom, right, top] = bounds;
							if (Math.abs(top - bottom) < 0.01 && right > left)
								horizontalRules.push([page.view[3] - top, left, right]);
							else if (Math.abs(right - left) < 0.01 && top > bottom)
								verticalRules.push([
									left,
									page.view[3] - top,
									page.view[3] - bottom,
								]);
						}
					}
				}
				return {
					items,
					horizontalRules,
					verticalRules,
					structure: await page.getStructTree(),
					links: (await page.getAnnotations()).map(({ url }) => url),
				};
			}),
		);
	} finally {
		await task.destroy();
	}
}

it.each(engines)(
	'%s keeps literal cell text separate from automatic links and line breaks',
	async (engine) => {
		const url = 'https://example.org/open';
		const literal = 'A "quote" #pagebreak() [B]';
		const [{ items, links }] = await pdfPages(
			await renderTable(engine, [row(literal, url, 'First\nSecond')], {
				gridTemplateColumns: [190, 170, 130],
			}),
		);
		expect(items.map(({ str }) => str)).toEqual([literal, url, 'First Second']);
		expect(links).toEqual([url]);
	},
);

it('jsPDF keeps wrapping, fonts and links independent across repeated cells', async () => {
	const url = 'https://example.org/';
	const [{ items, links }] = await pdfPages(
		await renderTable(
			'jsPDF',
			[
				row(
					[
						{ text: 'Hello', fontWeight: 'bold', href: url },
						{ text: ' world' },
					],
					'Hello world',
					'Hello world',
				),
			],
			{ gridTemplateColumns: [120, 40, 120], padding: 0 },
		),
	);
	expect(links).toEqual([url]);
	const [first, second, wide] = items.slice(-3);
	expect([first.str.trim(), second.str.trim(), wide.str]).toEqual([
		'Hello',
		'world',
		'Hello world',
	]);
	expect(first.transform[5]).toBeGreaterThan(second.transform[5]);
	expect(wide.fontName).toBe(first.fontName);
	expect(items[0].fontName).not.toBe(first.fontName);
});

it.each(engines)(
	'%s resolves asymmetric cell padding separately from the outer box',
	async (engine) => {
		for (const grid of [true, false]) {
			const [{ items, horizontalRules }] = await pdfPages(
				await renderCells(
					engine,
					[
						new Cell('A', { padding: [2, '4pt'], paddingLeft: 0 }),
						new Cell('B', { paddingTop: 0 }),
						new Cell('C', { paddingLeft: 8 }),
						new Cell('', { colSpan: 3, paddingTop: 7, paddingBottom: 13 }),
					],
					{
						gridTemplateColumns: ['1fr', '1fr', '1fr'],
						gridTemplateRows: [60, 'auto'],
						width: 236,
						padding: '10pt 10pt 10pt 0',
						paddingLeft: 16,
						cell: { paddingTop: 9, paddingRight: 5 },
						cellBorderWidth: 1,
					},
					0,
					grid,
					{
						gridCell: { padding: [3, 12] },
						tableCell: { padding: '6pt 18pt' },
						columns: [{ width: 247, padding: '11pt', paddingRight: 0 }],
					},
				),
				true,
			);
			expect(
				items.map(({ str, transform }) => [str, Math.round(transform[4])]),
			).toEqual([
				['A', 64],
				['B', grid ? 146 : 152],
				['C', 212],
			]);
			expect(items[1].transform[5] - items[0].transform[5]).toBeCloseTo(2, 1);
			expect(items[1].transform[5] - items[2].transform[5]).toBeCloseTo(9, 1);
			expect(
				[...new Set(horizontalRules.map(([y]) => Math.round(y)))].sort(
					(a, b) => a - b,
				),
			).toEqual([21, 81, 103]);
		}
	},
);

it.each(engines)(
	'%s collapses Grid and Table margins with siblings without repeating them across pages',
	async (engine) => {
		const render = async <N>(
			addNode: (node: N) => void,
			toArrayBuffer: () => Promise<RenderResult>,
			filler: N,
			layout: (rows: number[], settings: Partial<TableSettings>) => N,
			grid: boolean,
		) => {
			addNode(filler);
			addNode(
				layout([80, 80, 200, 100], {
					marginTop: '28pt',
					marginBottom: 35,
					paddingTop: 7,
					paddingBottom: 5,
					...(grid ? {} : { headerRows: 1 }),
				}),
			);
			addNode(layout([20], { marginTop: 12 }));
			const pages = await pdfPages(await toArrayBuffer(), true);
			const rules = pages.map(({ horizontalRules }) =>
				[...new Set(horizontalRules.map(([y]) => Math.round(y)))].sort(
					(a, b) => a - b,
				),
			);
			expect(rules).toEqual([
				[495, 575, 655],
				grid ? [7, 207, 307, 347, 367] : [7, 87, 287, 387, 427, 447],
			]);
		};
		const options = { marginTop: 0, marginBottom: 0 };
		for (const grid of [true, false]) {
			const args = (rows: number[], settings: Partial<TableSettings>) =>
				[
					rows.map(() => new Cell('')),
					{ gridTemplateColumns: [100], gridTemplateRows: rows, ...settings },
				] as const;
			const filler = { minHeight: 460, marginBottom: 13 };
			const Renderer = engine === 'jsPDF' ? JsPdfRenderer : TypstRenderer;
			const renderer = new Renderer(options);
			const Layout = grid ? Grid : Table;
			await render(
				(node) => renderer.add(node),
				() => renderer.toArrayBuffer(),
				new Node(filler),
				(rows, settings) => new Layout(...args(rows, settings)),
				grid,
			);
		}
	},
);

it.each(engines)(
	'%s sizes mixed fixed and fractional tracks within maxWidth',
	async (engine) => {
		const [{ items }] = await pdfPages(
			await renderTable(engine, [row('Left', 'Middle', 'Right')], {
				gridTemplateColumns: [96, '2fr', '1fr'],
				columnGap: 12,
				maxWidth: 300,
			}),
		);
		const left = items.find(({ str }) => str === 'Left');
		const middle = items.find(({ str }) => str === 'Middle');
		const right = items.find(({ str }) => str === 'Right');
		assert(left && middle && right);
		expect(middle.transform[4] - left.transform[4]).toBeCloseTo(108, 0);
		expect(right.transform[4] - left.transform[4]).toBeCloseTo(240, 0);
	},
);

it.each(engines)(
	'%s repeats a contiguous header and moves a wrapped row intact',
	async (engine) => {
		const url = 'https://example.org/record';
		const rows = [
			row('Name', 'Value'),
			row('Batch', 'Units'),
			row('First', 'One'),
			row(`Second ${'wrapped words '.repeat(5)}End`, [
				{ text: 'Two', fontWeight: 'bold', href: url },
			]),
			row('Third', 'Three'),
		];
		const pages = await pdfPages(
			await renderTable(
				engine,
				rows,
				{ gridTemplateColumns: [112, 150], headerRows: 2 },
				750,
			),
		);

		expect(
			pages.map(({ items }) =>
				items
					.map(({ str }) => str)
					.join(' ')
					.split(/\s+/),
			),
		).toEqual([
			['Name', 'Value', 'Batch', 'Units', 'First', 'One'],
			[
				'Name',
				'Value',
				'Batch',
				'Units',
				'Second',
				...Array.from({ length: 5 }, () => ['wrapped', 'words']).flat(),
				'End',
				'Two',
				'Third',
				'Three',
			],
		]);
		for (const { items } of pages) {
			const name = items.find(({ str }) => str === 'Name');
			const value = items.find(({ str }) => str === 'Value');
			assert(name && value);
			expect(value.transform[4] - name.transform[4]).toBeCloseTo(112, 0);
		}
		const start = pages[1].items.find(({ str }) => str.startsWith('Second'));
		const end = pages[1].items.find(({ str }) => str.endsWith('End'));
		assert(start && end);
		expect(end.transform[5]).toBeLessThan(start.transform[5]);
		expect(pages.map(({ links }) => links)).toEqual([[], [url]]);
		if (engine === 'Typst') {
			expect(pages[0].structure).toMatchObject({
				role: 'Root',
				children: [{ role: 'Document', children: [{ role: 'Table' }] }],
			});
			const roles = (node: (typeof pages)[number]['structure']): string[] => [
				node.role,
				...node.children.flatMap((child) =>
					'role' in child ? roles(child) : [],
				),
			];
			expect(
				roles(pages[0].structure).filter((role) => /^(TR|TH|TD)$/.test(role)),
			).toEqual([
				'TR',
				'TH',
				'TH',
				'TR',
				'TH',
				'TH',
				'TR',
				'TD',
				'TD',
				'TR',
				'TD',
				'TD',
				'TR',
				'TD',
				'TD',
			]);
			expect(roles(pages[1].structure)).toContain('TD');
		} else {
			expect(pages.map(({ structure }) => structure)).toEqual([null, null]);
		}
	},
);

it.each(engines)('%s uses even widths for equal fractions', async (engine) => {
	const [
		{
			items: [left, right],
			structure,
		},
	] = await pdfPages(
		await renderTable(engine, [row('Left', 'Right')], {
			width: 240,
			gridTemplateColumns: ['1fr', '1fr'],
		}),
	);
	expect([left.str, right.str]).toEqual(['Left', 'Right']);
	expect(right.transform[4] - left.transform[4]).toBeCloseTo(120, 0);
	if (engine === 'Typst') {
		const cell = {
			role: 'TD',
			children: [{ type: 'content', id: expect.any(String) }],
		};
		expect(structure).toMatchObject({
			role: 'Root',
			children: [
				{
					role: 'Document',
					children: [
						{
							role: 'Table',
							children: [{ role: 'TR', children: [cell, cell] }],
						},
					],
				},
			],
		});
	} else {
		expect(structure).toBeNull();
	}
});

it.each(engines)(
	'%s repeats node headers and keeps node content in its data cell',
	async (engine) => {
		const Renderer = engine === 'Typst' ? TypstRenderer : JsPdfRenderer;
		const renderer = new Renderer({ size: [240, 110], margin: 0 });
		const logo = new URL('../images/logo.png', import.meta.url).href;
		renderer.add(
			new Table(
				[
					new Cell(new Text('Name')),
					new Cell('Status'),
					new Cell('One'),
					new Cell(
						new Row([new Text('A'), new Text('B')], {
							width: 'fit-content',
							gap: 5,
						}),
					),
					new Cell(new Text('Three')),
					new Cell(new Image(logo, { width: 24, height: 20, alt: 'Logo' })),
				],
				{
					gridTemplateColumns: ['1fr', '1fr'],
					headerRows: 1,
					gridTemplateRows: [35, 55, 55],
				},
			),
		);
		const pages = await pdfPages(await renderer.toArrayBuffer());
		expect(
			pages.map(({ items }) =>
				items.flatMap(({ str }) => str.trim().split(/\s+/)),
			),
		).toEqual([
			['Name', 'Status', 'One', 'A', 'B'],
			['Name', 'Status', 'Three'],
		]);
		if (engine !== 'Typst') return;
		const children = (node: (typeof pages)[number]['structure']) =>
			node.children.filter((child) => 'role' in child);
		for (const [i, { structure }] of pages.entries()) {
			const [table] = children(children(structure)[0]);
			expect(table.role).toBe('Table');
			const [head, body] = children(table);
			expect([head.role, body.role]).toEqual(['THead', 'TBody']);
			const headers = children(children(head)[0]);
			const content = { type: 'content', id: expect.any(String) };
			for (const [column, header] of headers.entries()) {
				expect(header).toMatchObject({
					role: 'TH',
					scope: 'Column',
					structId: expect.any(String),
				});
				// Repeated headers are visible on both pages but tagged only once.
				expect(header.children).toMatchObject(
					i ? [] : [column ? content : { role: 'P' }],
				);
			}
			expect(headers[0].structId).not.toBe(headers[1].structId);
			const [name, status] = children(children(body)[i]);
			expect(name).toMatchObject({
				role: 'TD',
				headers: [headers[0].structId],
				children: [i ? { role: 'P' } : content],
			});
			expect(status).toMatchObject({
				role: 'TD',
				headers: [headers[1].structId],
				children: i ? [{ role: 'Figure', alt: 'Logo' }] : [content, content],
			});
		}
	},
);

it('Typst preserves a fixed header above repeated auto tracks across pages', async () => {
	const renderer = new TypstRenderer({ size: [200, 100], margin: 0 });
	const cells = ['Header', 'One', 'Two', 'Three'].map((text) => new Cell(text));
	renderer.add(
		new Table(cells, {
			gridTemplateColumns: [100],
			gridTemplateRows: [40, 'auto', 'auto', 'auto'],
			headerRows: 1,
			rowGap: 3,
		}),
	);
	const pages = await pdfPages(await renderer.toArrayBuffer());
	expect(pages.map(({ items }) => items.map((item) => item.str))).toEqual([
		['Header', 'One', 'Two'],
		['Header', 'Three'],
	]);
	for (const { items } of pages) {
		expect(items[0].transform[5] - items[1].transform[5]).toBeCloseTo(43, 2);
	}
});

it.each(engines)(
	'%s does not orphan a header when the first body row must move',
	async (engine) => {
		for (const { headers, body, filler } of [
			{ headers: ['Header'], body: 'Body', filler: 812 },
			{
				headers: ['Header', 'Units'],
				body: `Start ${'wrapped words '.repeat(5)}End`,
				filler: 750,
			},
		]) {
			const settings = {
				gridTemplateColumns: [100],
				headerRows: headers.length,
			};
			const header = headers.map((text) => row(text));
			const words = [...headers, ...body.split(/\s+/)];
			// The header alone fits here; only adding the body forces a move.
			const headerOnly = await pdfPages(
				await renderTable(engine, header, settings, filler),
			);
			expect(
				headerOnly.map(({ items }) => items.map(({ str }) => str)),
			).toEqual([headers]);
			for (const offset of [0, filler]) {
				const pages = await pdfPages(
					await renderTable(engine, [...header, row(body)], settings, offset),
				);
				expect(
					pages.map(({ items }) =>
						items.flatMap(({ str }) => str.split(/\s+/)),
					),
				).toEqual(offset ? [[], words] : [words]);
			}
		}
	},
);

it.each(engines)(
	'%s rejects a body row that cannot fit with its repeated header',
	async (engine) => {
		const { pdf, diagnostics } = await renderTable(
			engine,
			[row('Header'), row('Body')],
			{
				gridTemplateColumns: [520],
				cell: { padding: 210 },
				headerRows: 1,
			},
		);
		expect(pdf).toBeNull();
		expect(diagnostics.errors).toMatchObject([
			{
				code: 'vertical-overflow',
				message: expect.stringMatching(/row .*header.* do not fit/i),
			},
		]);
	},
);

it('validates complete rows, track counts, and Table-only headers', () => {
	const cells = [new Cell('Name'), new Cell('Value')];
	for (const invalid of [
		{ padding: ['4pt'] },
		{ gap: [4] },
		{ padding: [1, 2, 3] },
		{ padding: '1pt 2pt 3pt' },
		{ gap: [1, 2, 3, 4] },
	]) {
		expect(
			() =>
				new Grid(cells, { gridTemplateColumns: '1fr', ...invalid } as never),
		).toThrow(/lengths/);
	}
	expect(() => new Grid(cells, { gridTemplateColumns: '1fr 0fr' })).toThrow(
		/fractions/,
	);
	expect(
		() =>
			new Table(cells, {
				gridTemplateColumns: '1fr 1fr',
				gridTemplateRows: 'auto 24pt',
			}),
	).toThrow(/gridTemplateRows/);
	expect(
		() =>
			new Table([...cells, new Cell('Missing cell')], {
				gridTemplateColumns: [100, 100],
			}),
	).toThrow(/complete rows/);
	expect(
		() =>
			new Table(cells, {
				gridTemplateColumns: [100, 100],
				gridTemplateRows: [24, 24],
			}),
	).toThrow(/gridTemplateRows/);
	const invalid = { gridTemplateColumns: [100, 100], headerRows: 2 };
	expect(() => new Table(cells, invalid)).toThrow(/headerRows/);
	expect(() => new Grid(cells, invalid)).toThrow(
		/Grid does not support headerRows/,
	);
	const settings = { gridTemplateColumns: [100, 100] };
	expect(
		() => new Grid([new Cell('Invalid', { colSpan: 1.5 })], settings),
	).toThrow(/positive integer/);
	expect(
		() =>
			new Table(
				[cells[0], new Cell('Crosses', { colSpan: 2 }), cells[1]],
				settings,
			),
	).toThrow(/crosses a row boundary/);
});

it.each(engines)(
	'%s spans columns across pages without repeating or tagging Grid headers',
	async (engine) => {
		const url = 'https://example.org/open';
		const span = { colSpan: 2 };
		const cells = [
			new Cell('First spanning header', span),
			new Cell('Item'),
			new Cell('Second'),
			new Cell([{ text: 'Open', href: url }], span),
			new Cell('Third', span),
			new Cell('End'),
		];
		const settings = {
			gridTemplateColumns: [64, '2fr', '1fr'],
			gridTemplateRows: [42, 430, 430],
			width: 250,
			columnGap: 12,
			rowGap: 8,
		} as const;
		const grid = await pdfPages(
			await renderCells(engine, cells, settings, 0, true),
		);
		const table = await pdfPages(
			await renderCells(engine, cells, { ...settings, headerRows: 1 }),
		);
		const text = (pages: typeof grid) =>
			pages.map(({ items }) => items.map(({ str }) => str));
		expect(text(grid)).toEqual([
			['First spanning header', 'Item', 'Second', 'Open'],
			['Third', 'End'],
		]);
		expect(text(table)).toEqual([
			['First spanning header', 'Item', 'Second', 'Open'],
			['First spanning header', 'Item', 'Third', 'End'],
		]);
		for (const pages of [grid, table]) {
			expect(pages.map(({ links }) => links)).toEqual([[url], []]);
			const [first, item, second, open] = pages[0].items;
			expect(item.transform[4] - first.transform[4]).toBeCloseTo(196, 0);
			expect(open.transform[4] - second.transform[4]).toBeCloseTo(76, 0);
			expect(first.transform[5] - second.transform[5]).toBeCloseTo(50, 0);
		}
		if (engine === 'Typst') {
			expect(
				JSON.stringify(grid.map(({ structure }) => structure)),
			).not.toMatch(/"role":"(?:Table|TR|TH|TD)"/);
			expect(
				JSON.stringify(table[0].structure).match(/"role":"TH"/g),
			).toHaveLength(2);
		} else {
			expect([...grid, ...table].map(({ structure }) => structure)).toEqual([
				null,
				null,
				null,
				null,
			]);
		}
	},
);

it.each(engines)(
	'%s aligns cell content vertically without moving the tracks',
	async (engine) => {
		for (const grid of [false, true]) {
			const cells = [
				new Cell('Short'),
				new Cell('Alphabetical Watermelon', { colSpan: 2 }),
				new Cell('Below'),
				new Cell('End', { colSpan: 2 }),
			];
			const positions = [];
			for (const alignItems of ['start', 'center', 'end'] as const) {
				const [{ items }] = await pdfPages(
					await renderCells(
						engine,
						cells,
						{
							gridTemplateColumns: [80, 38, 47],
							gridTemplateRows: [100, 36],
							rowGap: 7,
							alignItems,
						},
						0,
						grid,
					),
				);
				const y = (name: string) => {
					const item = items.find(({ str }) => str === name);
					assert(item, name);
					return item.transform[5];
				};
				// Measure each baseline from the start of its row, using the next
				// identical short cell as a control for shifts outside the first row.
				positions.push([
					y('Short'),
					y('Alphabetical'),
					y('Watermelon'),
					y('Below'),
				]);
			}
			const [start, center, end] = positions;
			expect(start[0]).toBeCloseTo(start[1], 0);
			expect(end[0]).toBeCloseTo(end[2], 0);
			expect(start[0] - end[0]).toBeGreaterThan(start[1] - end[1]);
			for (const i of [0, 1, 2, 3]) {
				expect(start[i] - end[i]).toBeGreaterThan(5);
				expect(center[i]).toBeCloseTo((start[i] + end[i]) / 2, 0);
			}
			expect(start[0] - start[3]).toBeCloseTo(107, 0);
			expect(end[0] - end[3]).toBeCloseTo(43, 0);
		}
	},
);

it.each(engines)(
	'%s checks padding separately for identical cell content',
	async (engine) => {
		const { pdf, diagnostics } = await renderCells(
			engine,
			[new Cell('Same'), new Cell('Same', { paddingTop: 26 })],
			{ gridTemplateColumns: [100], gridTemplateRows: [30, 30] },
		);
		expect(pdf).toBeNull();
		expect(diagnostics.errors).toMatchObject([
			{
				code: 'vertical-overflow',
				message: expect.stringContaining(
					'row 2 content exceeds its track height',
				),
			},
		]);
	},
);

it.each(engines)(
	'%s rejects content taller than a fixed Grid row',
	async (engine) => {
		const { pdf, diagnostics } = await renderTable(
			engine,
			[row('Wrapped words '.repeat(5))],
			{
				gridTemplateColumns: [90],
				gridTemplateRows: [24],
			},
			0,
			true,
		);
		expect(pdf).toBeNull();
		expect(diagnostics.errors).toMatchObject([
			{
				code: 'vertical-overflow',
				message: expect.stringContaining('track height'),
			},
		]);
	},
);

it('Typst locates overflowing rich text among node and plain text cells', async () => {
	const result = await renderCells(
		'Typst',
		[
			new Cell(new Node({ height: 32 })),
			new Cell('OK'),
			new Cell([{ text: 'Watermelon', fontWeight: 'bold' }]),
		],
		{ gridTemplateColumns: [80, 80, 30] },
	);
	expect(result.pdf).toBeNull();
	expect(result.diagnostics.errors).toMatchObject([
		{
			code: 'horizontal-overflow',
			message: expect.stringContaining('row 1, cell 3'),
		},
	]);
});

it.each(engines)(
	'%s rejects unbreakable cell content but allows normal wrapping',
	async (engine) => {
		for (const grid of [false, true]) {
			const settings = { gridTemplateColumns: [28, 34, 96], columnGap: 11 };
			const cells = (content: RichText) => [
				new Cell(content, { colSpan: 2 }),
				new Cell('Neighbor'),
			];
			const word = [
				{ text: 'Blockable' },
				{ text: 'Blackberry', fontWeight: 'bold' as const },
			];
			const result = await renderCells(engine, cells(word), settings, 0, grid);
			expect(result.pdf).toBeNull();
			expect(result.diagnostics.errors).toMatchObject([
				{
					code: 'horizontal-overflow',
					message: expect.stringContaining('row 1, cell 1'),
				},
			]);
			const [{ items }] = await pdfPages(
				await renderCells(
					engine,
					cells([word[0], { ...word[1], text: ' Blackberry' }]),
					settings,
					0,
					grid,
				),
			);
			const [first, second, neighbor] = items;
			expect(items.map(({ str }) => str)).toEqual([
				'Blockable',
				'Blackberry',
				'Neighbor',
			]);
			expect(first.transform[5]).toBeGreaterThan(second.transform[5]);
			expect(neighbor.transform[4] - first.transform[4]).toBeCloseTo(84, 0);
		}
	},
);

it.each(engines)(
	'%s checks fixed rows in page headers and footers',
	async (engine) => {
		for (const grid of [false, true]) {
			for (const decoration of ['header', 'footer'] as const) {
				const settings = { gridTemplateColumns: [90], gridTemplateRows: [5] };
				const options = { decoration, columns: [{}] };
				const cells = [new Cell('Decoration')];
				const result = await renderCells(
					engine,
					cells,
					settings,
					80,
					grid,
					options,
				);
				expect(result.pdf).toBeNull();
				expect(result.diagnostics.errors).toMatchObject([
					{
						code: 'vertical-overflow',
						message: expect.stringContaining('track height'),
					},
				]);
				const [{ items }] = await pdfPages(
					await renderCells(
						engine,
						cells,
						{ ...settings, gridTemplateRows: [30] },
						80,
						grid,
						options,
					),
				);
				expect(items.map(({ str }) => str)).toEqual(['Decoration']);
			}
		}
	},
);

it.each(engines)(
	'%s splits rows in nested breakable Columns before moving to a fresh page',
	async (engine) => {
		for (const grid of [false, true]) {
			const cells = ['First', 'Second', 'Third'].map(
				(label) => new Cell(label),
			);
			const settings = {
				gridTemplateColumns: [100],
				gridTemplateRows: [160, 200, 100],
				...(grid ? {} : { headerRows: 1 }),
			};
			const inner = { paddingTop: 12, paddingBottom: 12 };
			const pageText = (pages: Awaited<ReturnType<typeof pdfPages>>) =>
				pages.map(({ items }) => items.map(({ str }) => str));
			const split = await pdfPages(
				await renderCells(engine, cells, settings, 430, grid, {
					columns: [inner, {}],
				}),
			);
			expect(pageText(split)).toEqual([
				['First', 'Second'],
				grid ? ['Third'] : ['First', 'Third'],
			]);
			const intact = await pdfPages(
				await renderCells(engine, cells, settings, 430, grid, {
					columns: [{ ...inner, breakInside: 'avoid' }, {}],
				}),
			);
			expect(pageText(intact)).toEqual([[], ['First', 'Second', 'Third']]);
		}
	},
);

it.each(engines)(
	'%s lays out spanning cells from the left in an RTL document',
	async (engine) => {
		for (const grid of [false, true]) {
			const cells = [
				new Cell('Alpha', { colSpan: 2 }),
				new Cell('Beta'),
				new Cell('Gamma'),
				new Cell('Delta', { colSpan: 2 }),
			];
			const [{ items }] = await pdfPages(
				await renderCells(
					engine,
					cells,
					{
						width: 250,
						gridTemplateColumns: [50, '1fr', '2fr'],
						columnGap: 10,
					},
					0,
					grid,
					{ language: 'ar' },
				),
			);
			expect(items.map(({ str }) => str)).toEqual([
				'Alpha',
				'Beta',
				'Gamma',
				'Delta',
			]);
			const [alpha, beta, gamma, delta] = items.map(
				({ transform }) => transform[4],
			);
			expect(alpha).toBeCloseTo(40.5, 1);
			expect(beta - alpha).toBeCloseTo(130, 0);
			expect(gamma - alpha).toBeCloseTo(0, 0);
			expect(delta - gamma).toBeCloseTo(60, 0);
		}
	},
);

it.each(engines)(
	'%s allows empty cells in short fixed rows',
	async (engine) => {
		for (const grid of [false, true]) {
			const cells = [
				new Cell('Before'),
				new Cell(''),
				new Cell([{ text: '' }]),
				new Cell('After'),
			];
			const [{ items }] = await pdfPages(
				await renderCells(
					engine,
					cells,
					{
						gridTemplateColumns: [100],
						gridTemplateRows: [44, 4, 5, 50],
						cell: { padding: 0 },
					},
					0,
					grid,
				),
			);
			expect(items.map(({ str }) => str)).toEqual(['Before', 'After']);
			expect(items[0].transform[5] - items[1].transform[5]).toBeCloseTo(53, 0);
		}
	},
);

it.each(engines)(
	'%s hides empty spanning cell borders without changing row geometry',
	async (engine) => {
		for (const grid of [false, true]) {
			const cells = [
				new Cell('Before'),
				new Cell('Side'),
				new Cell([{ text: ' \t' }], { colSpan: 2 }),
				new Cell('After'),
				new Cell('', { colSpan: 1 }),
			];
			for (const [spacer, padding, height, border] of [
				[16, 1, 16, 6],
				['auto', 3, 9, 1.5],
				['auto', 0, 3, 1.5],
			] as const) {
				for (const emptyCells of [undefined, 'hide'] as const) {
					const [{ items, horizontalRules, verticalRules }] = await pdfPages(
						await renderCells(
							engine,
							cells,
							{
								gridTemplateColumns: [50, 70],
								columnGap: 10,
								rowGap: 5,
								gridTemplateRows: [34, spacer, 40],
								cell: { padding },
								cellBorderWidth: border,
								emptyCells,
							},
							0,
							grid,
						),
						true,
					);
					expect(items.map(({ str }) => str)).toEqual([
						'Before',
						'Side',
						'After',
					]);
					expect(items[0].transform[5] - items[2].transform[5]).toBeCloseTo(
						34 + 10 + height,
						1,
					);
					const rulesAt = (y: number) =>
						horizontalRules.filter(([at]) => Math.abs(at - y) < 0.02);
					const half = border / 2;
					const near = (actual: number, expected: number) =>
						Math.abs(actual - expected) < 0.02;
					for (const y of [39, 39 + height]) {
						if (emptyCells === 'hide') expect(rulesAt(y)).toHaveLength(0);
						else
							expect(
								rulesAt(y).some(
									([, left, right]) =>
										near(left, 36 - half) && near(right, 166 + half),
								),
							).toBe(true);
					}
					for (const x of [36, 166]) {
						expect(
							verticalRules.some(
								([at, top, bottom]) =>
									near(at, x) &&
									near(top, 39 - half) &&
									near(bottom, 39 + height + half),
							),
						).toBe(emptyCells !== 'hide');
					}
					const lastRow = rulesAt(44 + height);
					expect(
						lastRow.some(([, left, right]) => left < 37 && right > 85),
					).toBe(true);
					expect(lastRow.some(([, left]) => left > 90)).toBe(
						emptyCells !== 'hide',
					);
				}
			}
		}
	},
);

it.each(engines)(
	'%s counts borders against fixed cell width and row height',
	async (engine) => {
		for (const grid of [false, true]) {
			const cells = [new Cell('')];
			const settings = {
				gridTemplateColumns: [10],
				gridTemplateRows: [10],
				cell: { padding: 1 },
				cellBorderWidth: 4,
				emptyCells: 'hide',
			} as const;
			await pdfPages(await renderCells(engine, cells, settings, 0, grid));
			for (const [size, code] of [
				[{ gridTemplateColumns: [9] }, 'horizontal-overflow'],
				[{ gridTemplateRows: [9] }, 'vertical-overflow'],
			] as const) {
				const result = await renderCells(
					engine,
					cells,
					{ ...settings, ...size },
					0,
					grid,
				);
				expect(result.pdf).toBeNull();
				expect(result.diagnostics.errors).toMatchObject([{ code }]);
			}
			const word = [new Cell('Watermelon')];
			const column = { gridTemplateColumns: [70], cell: { padding: 1 } };
			await pdfPages(
				await renderCells(
					engine,
					word,
					{ ...column, cellBorderWidth: 0 },
					0,
					grid,
				),
			);
			const narrow = await renderCells(
				engine,
				word,
				{ ...column, cellBorderWidth: 10 },
				0,
				grid,
			);
			expect(narrow.pdf).toBeNull();
			expect(narrow.diagnostics.errors).toMatchObject([
				{
					code: 'horizontal-overflow',
					message: expect.stringContaining('cell 1'),
				},
			]);
		}
	},
);

it.each(engines)(
	'%s checks fixed tracks against the active page size',
	async (engine) => {
		const settings = { gridTemplateColumns: [350, 295], columnGap: 12 };
		const cells = [new Cell('Start'), new Cell('End')];
		const portrait = await renderTable(
			engine,
			[row('Start', 'End')],
			settings,
			0,
			true,
		);
		expect(portrait.pdf).toBeNull();
		expect(portrait.diagnostics.errors).toMatchObject([
			{ code: 'horizontal-overflow' },
		]);
		const landscape = { size: 'a4 landscape' } as const;
		const Renderer = engine === 'jsPDF' ? JsPdfRenderer : TypstRenderer;
		const result = await new Renderer()
			.addPage(new Grid(cells, settings), landscape)
			.toArrayBuffer();
		const [
			{
				items: [start, end],
			},
		] = await pdfPages(result);
		expect([start.str, end.str]).toEqual(['Start', 'End']);
		expect(end.transform[4] - start.transform[4]).toBeCloseTo(362, 0);
	},
);
