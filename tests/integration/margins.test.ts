import assert from 'node:assert/strict';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { expect, it } from 'vitest';
import {
	Column,
	Delta,
	Node,
	PageBreak,
	Paragraph,
	Text,
	type TextSettings,
} from '../../index.ts';
import * as jspdf from '../../jspdf.ts';
import { Renderer as JsPdfRenderer } from '../../jspdf.ts';
import * as typst from '../../typst.ts';
import { Renderer } from '../../typst.ts';
import { deltaToTypst, renderTypst } from '../../typst-util.ts';
import { extractPdfSnapshot } from '../regression/extract-pdf-snapshot.ts';
import { renderPdf } from '../render-pdf.ts';

import { firstPage, openPdf, pdfFills, testEngines } from './helpers.ts';

testEngines(
	'$name collapses inherited paragraph margins and drops them at page starts',
	async ({ engine }) => {
		for (const height of [230, 69]) {
			const renderer = new engine.Renderer({
				size: [180, height],
				margin: 10,
				fontSize: 10,
				lineHeight: 2,
				paragraph: { marginTop: '4pt', marginBottom: 8 },
			});
			renderer.add(
				new Paragraph('A'),
				new Paragraph('B', { marginBottom: 0 }),
				new Paragraph('C', { marginTop: 0 }),
				new Delta([{ insert: 'D\nE\n\nF\n' }], {
					paragraph: { marginBottom: 0 },
				}),
				new Text('G'),
			);
			const { pages } = await extractPdfSnapshot(await renderPdf(renderer));
			const rows = pages.map((page) =>
				page.items.filter((item) => item.text.trim()),
			);
			expect(rows.map((row) => row.map((item) => item.text).join(''))).toEqual(
				height === 230 ? ['ABCDEFG'] : ['AB', 'CD', 'E', 'FG'],
			);
			for (const row of rows) expect(height - row[0].y).toBeCloseTo(23.12, 1);
			if (height === 230) {
				// Each line occupies 20pt, even at the boundary between nodes.
				let baseline = height - 23.12;
				for (const [i, advance] of [28, 20, 28, 24, 44, 20].entries()) {
					baseline -= advance;
					expect(rows[0][i + 1].y).toBeCloseTo(baseline, 1);
				}
			}
		}
	},
);

it.each(['jspdf', 'typst', 'typst-util'])(
	'uses font metrics and the larger adjacent paragraph or heading margin in %s',
	async (backend) => {
		const ops = [
			{ insert: 'A\nB\nTitle' },
			{ insert: '\n', attributes: { header: 1 } },
			{ insert: 'C\n' },
		];
		const options = {
			fontSize: 10,
			lineHeight: 1,
			paragraph: { marginTop: 4, marginBottom: '8px' as const },
			headings: { 1: { fontSize: 10, marginTop: 11, marginBottom: 2 } },
		};
		const renderer = backend === 'jspdf' ? new JsPdfRenderer() : new Renderer();
		const data =
			backend === 'typst-util'
				? await renderTypst(deltaToTypst(ops, options))
				: new Uint8Array(
						await renderPdf(renderer.add(new Delta(ops, options))),
					);
		const { items } = await firstPage(data);
		const lines = items.filter((item) => item.str.trim());
		expect(lines.map((line) => line.str.trim())).toEqual([
			'A',
			'B',
			'Title',
			'C',
		]);
		for (const [i, margin] of [6, 11, 4].entries())
			expect(lines[i].transform[5] - lines[i + 1].transform[5]).toBeCloseTo(
				10 + margin,
				2,
			);
	},
);

testEngines(
	'$name aligns the sections and keeps decoration margins outside the nodes',
	async ({ engine }) => {
		async function render(margin?: number) {
			const renderer = new engine.Renderer({ marginLeft: 47, marginRight: 29 });
			const width = renderer.contentWidth;
			renderer.setHeader(new Text('HEADER', { width }), {
				marginBottom: margin,
			});
			renderer.setFooter(new Text('FOOTER', { width }), {
				marginTop: margin,
			});
			renderer.add(new Text('LEFT', { width }));
			renderer.add(new Text('RIGHT', { width, textAlign: 'right' }));
			const { pages } = await extractPdfSnapshot(await renderPdf(renderer));
			expect(pages).toHaveLength(1);
			return {
				...pages[0],
				items: pages[0].items.filter(({ text }) => text.trim()),
			};
		}
		const page = await render();
		const noGap = await render(0);
		const [header, left, right, footer] = page.items;
		expect(page.items.map(({ text }) => text)).toEqual([
			'HEADER',
			'LEFT',
			'RIGHT',
			'FOOTER',
		]);
		for (const item of [header, left, footer])
			expect(item.x).toBeCloseTo(47, 0);
		expect(page.width - right.x - right.width).toBeCloseTo(29, 0);
		expect(header.y).toBe(noGap.items[0].y);
		expect(footer.y).toBe(noGap.items[3].y);
		expect(noGap.items[1].y - left.y).toBeCloseTo(12, 0);
	},
);

testEngines(
	'$name applies renderer margin before side overrides',
	async ({ engine }) => {
		const renderer = new engine.Renderer({
			size: [300, 400],
			margin: '1pc',
			marginLeft: 0,
			marginBottom: 21,
		});
		expect(renderer.contentWidth).toBe(288);
		expect(renderer.totalPageMargins).toBe(33);
		renderer.add(
			new Node({
				width: 90,
				height: 25,
				backgroundColor: '#ff0000',
			}),
		);
		const { operations } = await firstPage(
			new Uint8Array(await renderPdf(renderer)),
		);
		const box = pdfFills(operations).find(({ color }) => color === '#ff0000');
		expect(box?.bounds.map(Math.round)).toEqual([0, 363, 90, 388]);
	},
);

it.each([
	['jsPDF page body', jspdf, false],
	['Typst page body', typst, false],
	['jsPDF splittable column', jspdf, true],
	['Typst splittable column', typst, true],
] as const)(
	'places text margins outside the box and discards them at page edges in a %s',
	async (_, engine, nested) => {
		const renderer = new engine.Renderer({ marginTop: 0, marginBottom: 0 });
		const parent = nested
			? new Column({
					breakInside: 'auto',
					width: 220,
				})
			: renderer;
		if (parent instanceof Column) renderer.add(parent);
		const add = (
			label: string,
			fixedHeight: number,
			marginTop: number,
			marginBottom: number,
		) => {
			const settings: TextSettings = {
				width: 220,
				height: `${fixedHeight}mm` as const,
				paddingTop: 4,
				marginTop,
				marginBottom,
				backgroundColor: '#c6e4ff',
			};
			parent.add(new Text(label, settings));
		};
		add('First', 20, 40, 8);
		add('Second', 260, 12, 80);
		// The third box would fit without the adjoining gap, but not with it.
		add('Automatic', 10, 32, 16);
		parent.add(new PageBreak());
		add('Explicit', 20, 44, 0);
		const task = openPdf(new Uint8Array(await renderPdf(renderer)));
		try {
			const pdf = await task.promise;
			expect(pdf.numPages).toBe(3);
			for (const [index, labels] of [
				['First', 'Second'],
				['Automatic'],
				['Explicit'],
			].entries()) {
				const page = await pdf.getPage(index + 1);
				const { items } = await page.getTextContent();
				const text = items.flatMap((item) =>
					'str' in item && item.str ? [item] : [],
				);
				expect(text.map((item) => item.str)).toEqual(labels);
				const boxes = pdfFills(await page.getOperatorList())
					.slice(1)
					.map(({ bounds }) => bounds);
				expect(boxes).toHaveLength(labels.length);
				const pt = (mm: number) => (mm * 72) / 25.4;
				expect(boxes[0][3]).toBeCloseTo(page.view[3], 1);
				expect(boxes[0][3] - boxes[0][1]).toBeCloseTo(
					pt(index === 1 ? 10 : 20),
					1,
				);
				if (index === 0) {
					expect(boxes[0][1] - boxes[1][3]).toBeCloseTo(12, 1);
					expect(boxes[1][3] - boxes[1][1]).toBeCloseTo(pt(260), 1);
					expect(boxes[0][3] - text[0].transform[5]).toBeCloseTo(
						boxes[1][3] - text[1].transform[5],
						1,
					);
				}
			}
		} finally {
			await task.destroy();
		}
	},
);

it.each(['jspdf', 'typst'])(
	'discards Quill heading margins at page edges but keeps interior gaps in %s',
	async (backend) => {
		const ops = [
			{ insert: 'Intro\nHeading' },
			{ insert: '\n', attributes: { header: 1 } },
			{ insert: '\nBody\nFinal' },
			{ insert: '\n', attributes: { header: 2 } },
		];
		async function render(margins: boolean) {
			const renderer =
				backend === 'jspdf'
					? new jspdf.Renderer({ marginTop: 0, marginBottom: 0 })
					: new typst.Renderer({ marginTop: 0, marginBottom: 0 });
			const filler = { width: 320, height: 809 };
			const settings = {
				width: 320,
				headings: {
					1: {
						fontSize: 16,
						marginTop: margins ? 45 : 0,
						marginBottom: margins ? 7 : 0,
					},
					2: {
						fontSize: 16,
						marginTop: margins ? 9 : 0,
						marginBottom: margins ? 900 : 0,
					},
				},
			};
			renderer.add(new Text('Filler', filler));
			renderer.add(new Delta(ops, settings));
			const task = openPdf(new Uint8Array(await renderPdf(renderer)));
			try {
				const pdf = await task.promise;
				expect(pdf.numPages).toBe(2);
				const pages = await Promise.all(
					[1, 2].map(async (n) =>
						(await (await pdf.getPage(n)).getTextContent()).items.flatMap(
							(item) => ('str' in item && item.str ? [item] : []),
						),
					),
				);
				expect(pages.map((items) => items.map((item) => item.str))).toEqual([
					['Filler', 'Intro'],
					['Heading', 'Body', 'Final'],
				]);
				return pages[1].map((item) => item.transform[5]);
			} finally {
				await task.destroy();
			}
		}
		const [heading, body, final] = await render(true);
		const [zeroHeading, zeroBody, zeroFinal] = await render(false);
		expect(heading).toBeCloseTo(zeroHeading, 2);
		expect(heading - body - (zeroHeading - zeroBody)).toBeCloseTo(7, 2);
		expect(body - final - (zeroBody - zeroFinal)).toBeCloseTo(9, 2);
	},
);

it.each(['jspdf', 'typst'])(
	'drops leading Quill blanks on first and continuation pages in %s',
	async (backend) => {
		async function render(blanks: string) {
			const renderer =
				backend === 'jspdf'
					? new jspdf.Renderer({ marginTop: 0, marginBottom: 0 })
					: new typst.Renderer({ marginTop: 0, marginBottom: 0 });
			const first = [{ insert: `${blanks}First\n` }];
			const continued = [{ insert: `Before\n${blanks}After\n${blanks}End\n` }];
			const settings = { width: 320, fontSize: 12 };
			// Leave room for Before but not After on page one in both engines.
			const filler = { width: 320, height: 806 };
			renderer.add(new Delta(first, settings));
			renderer.add(new Text('Filler', filler));
			renderer.add(new Delta(continued, settings));
			const task = openPdf(new Uint8Array(await renderPdf(renderer)));
			try {
				const pdf = await task.promise;
				expect(pdf.numPages).toBe(2);
				const pages = await Promise.all(
					[1, 2].map(async (n) =>
						(await (await pdf.getPage(n)).getTextContent()).items.flatMap(
							(item) => ('str' in item && item.str ? [item] : []),
						),
					),
				);
				expect(pages.map((items) => items.map((item) => item.str))).toEqual([
					['First', 'Filler', 'Before'],
					['After', 'End'],
				]);
				return [
					pages[0][0].transform[5],
					...pages[1].map((item) => item.transform[5]),
				];
			} finally {
				await task.destroy();
			}
		}
		const [first, after, end] = await render('\n\n');
		const [referenceFirst, referenceAfter, referenceEnd] = await render('');
		expect(first).toBeCloseTo(referenceFirst, 2);
		expect(after).toBeCloseTo(referenceAfter, 2);
		expect(referenceEnd - end).toBeCloseTo(2 * 12 * 1.4, 2);
	},
);

it('does not propagate the final child margin through a nested column', async () => {
	async function gap(marginBottom: number) {
		const renderer = new Renderer();
		renderer.add(
			new Column({ breakInside: 'auto', width: 300 }).add(
				new Column({ width: 280 }).add(
					new Column({ width: 250, marginBottom }).add(new Text('Matrixende')),
				),
				new Text('Folgende Überschrift'),
			),
		);
		const { items } = await firstPage(
			new Uint8Array(await renderPdf(renderer)),
		);
		const end = items.find((item) => item.str === 'Matrixende');
		const heading = items.find((item) => item.str === 'Folgende Überschrift');
		assert(end && heading);
		return end.transform[5] - heading.transform[5];
	}
	expect(await gap(12)).toBeCloseTo(await gap(0), 1);
});

it.each([
	['jsPDF page body', jspdf, false],
	['Typst page body', typst, false],
	['jsPDF splittable column', jspdf, true],
	['Typst splittable column', typst, true],
] as const)(
	'fits siblings using one collapsed gap and omits empty boxes in a %s',
	async (_, engine, nested) => {
		const renderer = new engine.Renderer({ marginTop: 0, marginBottom: 0 });
		const parent = nested
			? new Column({
					breakInside: 'auto',
					width: 200,
				})
			: renderer;
		if (parent instanceof Column) renderer.add(parent);
		const add = (node: Node) => parent.add(node);
		const start = (label: string, height: number, settings: TextSettings) =>
			new Text(label, {
				width: 180,
				height: height,
				...settings,
			});
		const empty = new Node({
			marginTop: 200,
			marginBottom: 200,
		});
		const marker = new PageBreak();
		add(start('First', 390, { marginTop: 60, marginBottom: 8 }));
		add(empty);
		add(
			start('Fits after collapse', 438, { marginTop: 12, marginBottom: 300 }),
		);
		add(marker);
		add(start('After explicit break', 20, { marginTop: 300 }));
		const { pdf: buffer, diagnostics } = await renderer.toArrayBuffer();
		assert(buffer, JSON.stringify(diagnostics.errors));
		const pdf = getDocument({
			data: new Uint8Array(buffer),
		});
		try {
			const document = await pdf.promise;
			expect(document.numPages).toBe(2);
			const first = (
				await (await document.getPage(1)).getTextContent()
			).items.flatMap((item) => ('str' in item && item.str ? [item] : []));
			const second = (
				await (await document.getPage(2)).getTextContent()
			).items.flatMap((item) => ('str' in item && item.str ? [item] : []));
			expect(first.map(({ str }) => str)).toEqual([
				'First',
				'Fits after collapse',
			]);
			expect(second.map(({ str }) => str)).toEqual(['After explicit break']);
			expect(first[0].transform[5] - first[1].transform[5]).toBeCloseTo(402, 2);
			expect(second[0].transform[5]).toBeCloseTo(first[0].transform[5], 2);
		} finally {
			await pdf.destroy();
		}
		expect(diagnostics.warnings).toMatchObject([{ code: 'empty-body-node' }]);
	},
);

it('rejects negative body margins', () => {
	expect(() => new Node({ marginTop: -1 })).toThrow(RangeError);
	expect(() => new Text('Text', { marginBottom: -1 })).toThrow(RangeError);
});

it('measures a custom Typst box before letting its margins participate in body flow', async () => {
	class EmptyNativeBox extends typst.LayoutNode {
		protected async content() {
			return '#block(height: 0pt)[]';
		}
	}
	const renderer = new Renderer();
	const column = new Column({ width: 200 });
	column.add(new Text('Before', { marginBottom: 16 }));
	column.add(
		new typst.CustomNode(
			() => new EmptyNativeBox({ marginTop: 140, marginBottom: 160 }),
		),
	);
	column.add(new Text('After'));
	renderer.add(column);
	const { pdf, diagnostics } = await renderer.toArrayBuffer();
	assert(pdf, JSON.stringify(diagnostics.errors));
	const { items } = await firstPage(new Uint8Array(pdf));
	const before = items.find((item) => item.str === 'Before');
	const after = items.find((item) => item.str === 'After');
	assert(before && after);
	expect(before.transform[5] - after.transform[5]).toBeLessThan(40);
	expect(diagnostics.warnings).toMatchObject([
		{
			code: 'empty-body-node',
			message: 'Skipping zero-height body node (EmptyNativeBox).',
		},
	]);
});
