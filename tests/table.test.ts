import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { assert, expect, it } from 'vitest';
import { Node as JsPdfNode } from '../jspdf/Node.ts';
import { Renderer as JsPdfRenderer } from '../jspdf/Renderer.ts';
import { Table as JsPdfTable } from '../jspdf/Table.ts';
import type { RenderResult } from '../shared/layout-diagnostics.ts';
import type { RichText } from '../shared/rich-text.ts';
import { TableCell, TableRow, type TableSettings } from '../shared/table.ts';
import { Node as TypstNode } from '../typst/nodes.ts';
import { Renderer as TypstRenderer } from '../typst/renderer.ts';
import { Table as TypstTable } from '../typst/table.ts';

const row = (...cells: RichText[]) =>
	new TableRow(cells.map((content) => new TableCell(content)));

const engines = ['jsPDF', 'Typst'] as const;

function renderTable(
	engine: (typeof engines)[number],
	rows: TableRow[],
	settings: TableSettings,
	filler = 0,
) {
	const options = { insetTop: 0, insetBottom: 0 };
	if (engine === 'jsPDF') {
		const renderer = new JsPdfRenderer(options);
		if (filler)
			renderer.addNode(
				new JsPdfNode(renderer, { minHeight: renderer.toPDFUnit(filler) }),
			);
		return renderer
			.addNode(new JsPdfTable(renderer, rows, settings))
			.toArrayBuffer();
	}
	const renderer = new TypstRenderer(options);
	if (filler)
		renderer.addNode(
			new TypstNode(renderer, { minHeight: renderer.toPDFUnit(filler) }),
		);
	return renderer
		.addNode(new TypstTable(renderer, rows, settings))
		.toArrayBuffer();
}

async function pdfPages({ pdf: buffer, diagnostics }: RenderResult) {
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
				return {
					items,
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
	'%s scales actual table tracks at maxWidth',
	async (engine) => {
		const [{ items }] = await pdfPages(
			await renderTable(engine, [row('Left', 'Right')], {
				columnWidths: [150, 100],
				maxWidth: 175,
			}),
		);
		const left = items.find(({ str }) => str === 'Left');
		const right = items.find(({ str }) => str === 'Right');
		assert(left && right);
		expect(right.transform[4] - left.transform[4]).toBeCloseTo(105, 0);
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
				{ text: 'Two', bold: true, link: url },
			]),
			row('Third', 'Three'),
		];
		const pages = await pdfPages(
			await renderTable(
				engine,
				rows,
				{ columnWidths: [112, 150], headerRows: 2 },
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

it.each(engines)(
	'%s uses even widths when fixed columns are omitted',
	async (engine) => {
		const [
			{
				items: [left, right],
				structure,
			},
		] = await pdfPages(
			await renderTable(engine, [row('Left', 'Right')], { width: 240 }),
		);
		expect([left.str, right.str]).toEqual(['Left', 'Right']);
		expect(right.transform[4] - left.transform[4]).toBeCloseTo(120, 0);
		if (engine === 'Typst') {
			expect(structure).toMatchObject({
				role: 'Root',
				children: [
					{
						role: 'Document',
						children: [
							{
								role: 'Table',
								children: [
									{ role: 'TR', children: [{ role: 'TD' }, { role: 'TD' }] },
								],
							},
						],
					},
				],
			});
		} else {
			expect(structure).toBeNull();
		}
	},
);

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
			const settings = { width: 100, headerRows: headers.length };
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
				width: 520,
				cellPadding: 210,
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

it('validates rectangular rows, column widths, and the header length', () => {
	const renderer = new JsPdfRenderer();
	const rows = [row('Name', 'Value')];
	expect(
		() => new JsPdfTable(renderer, [...rows, row('Missing cell')]),
	).toThrow(/cell count/);
	expect(() => new JsPdfTable(renderer, rows, { columnWidths: [100] })).toThrow(
		/column/,
	);
	expect(() => new JsPdfTable(renderer, rows, { headerRows: 2 })).toThrow(
		/headerRows/,
	);
});
