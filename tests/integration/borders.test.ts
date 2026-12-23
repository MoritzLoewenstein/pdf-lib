import assert from 'node:assert/strict';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { expect, it } from 'vitest';
import {
	type BorderSettings,
	Column,
	Node,
	type NodeSettings,
	PageBreak,
	Row,
	Text,
} from '../../index.ts';
import * as jspdf from '../../jspdf.ts';
import { extractPdfSnapshot } from '../regression/extract-pdf-snapshot.ts';
import { renderPdf } from '../render-pdf.ts';

import {
	firstPage,
	pagePixels,
	pdfFills,
	pdfStrokes,
	testEngines,
} from './helpers.ts';

testEngines(
	'$name rounds the fill and borders without shifting the box',
	async ({ engine, name }) => {
		const renderer = new engine.Renderer({ marginLeft: 30, marginTop: 20 });
		const corners: NodeSettings[] = [
			{},
			{ borderRadius: '24px' },
			{
				borderRadius: ['40px', 8, 12, 4],
				borderTopRightRadius: 0,
			},
			{
				borderBottomLeftRadius: 18,
				backgroundColor: '#ff0',
				borderRight: '3pt solid #0f0',
			},
			{
				borderRadius: 15,
				border: '3pt solid #00f',
				borderTop: '9pt solid #f00',
			},
			{
				height: undefined,
				minHeight: 46,
				borderRadius: 15,
				border: '3pt solid #00f',
				borderTop: '9pt solid #f00',
				borderLeft: 'none',
			},
		];
		for (const settings of corners) {
			renderer.add(
				new Node({
					width: 100,
					height: 46,
					backgroundColor: '#00ffff',
					borderTop: '6pt solid #f00',
					borderRight: '3pt solid #00f',
					...settings,
				}),
			);
		}
		const row = new Row({
			width: 200,
			breakInside: 'avoid',
			alignItems: 'stretch',
		});
		row.add(
			new Node({
				...corners[5],
				width: 100,
				height: 30,
				minHeight: undefined,
				backgroundColor: '#00ffff',
			}),
		);
		row.add(new Node({ width: 90, height: 46 }));
		renderer.add(row);
		const uniformBorder: NodeSettings = {
			width: 100,
			borderRadius: 30,
			border: '6pt solid #ff000080',
			backgroundColor: '#00ffff',
		};
		renderer.add(new Node({ ...uniformBorder, height: 40 }));
		const uniformRow = new Row({
			width: 200,
			breakInside: 'avoid',
			alignItems: 'stretch',
		});
		uniformRow.add(new Node({ ...uniformBorder, height: 20 }));
		uniformRow.add(new Node({ width: 90, height: 44 }));
		renderer.add(uniformRow);
		// Reuse the same dimensions with matching, translucent and distinct paints.
		for (const borderTop of [
			'9pt solid #00f',
			'9pt solid #0000ff80',
			'9pt solid #0f0',
		] as const)
			renderer.add(
				new Node({
					...corners[4],
					width: 100,
					height: 46,
					borderTop,
					backgroundColor: '#ff0',
				}),
			);
		renderer.add(new PageBreak());
		const fragmentBorder: NodeSettings = {
			width: 100,
			borderRadius: 15,
			border: '3pt solid #00f',
			borderTop: '9pt solid #f00',
			borderRight: 'none',
			backgroundColor: '#00ffff',
		};
		const column = new Column({
			...fragmentBorder,
			breakInside: 'auto',
		});
		for (const label of ['FIRST', 'SECOND', 'THIRD'])
			column.add(new Text(label, { width: 80, height: 300 }));
		renderer.add(column);
		renderer.add(new PageBreak());
		renderer.add(new Node({ ...fragmentBorder, fillLastPage: true }));
		const task = getDocument({
			data: new Uint8Array(await renderPdf(renderer)),
		});
		try {
			const pdf = await task.promise;
			const renderPage = (pageNumber: number) => pagePixels(pdf, pageNumber);
			const pixel = await renderPage(1);
			expect(pixel(32, 22)).toEqual([255, 0, 0]); // Square default.
			expect(pixel(32, 68)).toEqual([255, 255, 255]); // Rounded corner is empty.
			expect(pixel(80, 68)).toEqual([255, 0, 0]); // Top edge retains position and color.
			expect(pixel(128, 86)).toEqual([0, 0, 255]); // Right edge retains position and color.
			expect(pixel(32, 86)).toEqual([0, 255, 255]); // Left edge remains unbordered.
			expect(pixel(80, 87)).toEqual([0, 255, 255]); // Fill still covers the interior.
			expect(pixel(34, 116)).toEqual([255, 255, 255]); // Oversize top left.
			expect(pixel(42, 116)).toEqual([255, 255, 255]); // A lone corner may exceed half the height.
			expect(pixel(127, 114)).toEqual([255, 0, 0]); // Explicit zero at top right.
			expect(pixel(128, 156)).toEqual([255, 255, 255]); // Bottom right is rounded …
			expect(pixel(125, 153)).not.toEqual([255, 255, 255]); // … but less than top left.
			expect(pixel(30, 157)).toEqual([255, 255, 255]); // Inherited radius …
			expect(pixel(33, 154)).toEqual([0, 255, 255]); // … only a small bottom-left curve.
			expect(pixel(32, 201)).toEqual([255, 255, 255]); // Bottom left only, no global default.
			expect(pixel(80, 180)).toEqual([255, 255, 0]);
			expect(pixel(127, 201)).toEqual([0, 255, 0]); // No rounding on the opposite corner.
			expect(pixel(34, 211)).toEqual([255, 0, 0]); // Thick top extends further around the corner.
			expect(pixel(32, 214)).toEqual([0, 0, 255]); // Thin left still owns the rest of the join.
			expect(pixel(32, 260)).toEqual([255, 0, 0]); // No left border: top continues to the tangent.
			expect(pixel(32, 277)).toEqual([0, 255, 255]); // Left stays unbordered below the curve.
			expect(pixel(32, 306)).toEqual([255, 0, 0]); // The stretched cell uses the same corner join.
			expect(pixel(80, 340)).toEqual([0, 0, 255]); // Its bottom border follows the taller cell.
			expect(pixel(32, 344)).toEqual([255, 255, 255]); // The oversized uniform radius clamps to half the height.
			expect(pixel(80, 350)).toEqual([0, 255, 255]); // The fill isn't displaced by the stroke.
			for (const y of [343, 424]) {
				// Cyan behind translucent red, not white (which would leave red at 255).
				for (const channel of pixel(80, y))
					expect(channel).toBeCloseTo(127.5, -1);
			}
			expect(pixel(80, 430)).toEqual([0, 0, 255]);
			for (const channel of pixel(34, 479))
				expect(channel).toBeCloseTo(127.5, -1);
			expect(pixel(34, 525)).toEqual([0, 255, 0]);
			expect(pixel(80, 540)).toEqual([255, 255, 0]);
			expect(pdf.numPages).toBe(4);
			for (const [pageNumber, content] of [
				[2, ['FIRST', 'SECOND']],
				[3, ['THIRD']],
				[4, []],
			] as const) {
				const page = await pdf.getPage(pageNumber);
				const { items } = await page.getTextContent();
				expect(
					items.flatMap((item) =>
						'str' in item && item.str.trim() ? [item.str.trim()] : [],
					),
				).toEqual(content);
				const pixel = await renderPage(pageNumber);
				expect(pixel(32, 22)).toEqual([255, 255, 255]); // Rounded corner is empty.
				expect(pixel(80, 24)).toEqual([255, 0, 0]); // Top edge remains visible.
				expect(pixel(31, 48)).toEqual([0, 0, 255]); // Left edge remains visible.
				if (name === 'jsPDF') {
					expect(pixel(34, 27)).toEqual([255, 0, 0]); // Thick top takes more of the corner.
					expect(pixel(32, 30)).toEqual([0, 0, 255]);
				}
				expect(pixel(127, 30)).toEqual([255, 0, 0]); // Top tapers into the missing side.
				expect(pixel(127, 48)).toEqual([0, 255, 255]); // No border below the curve.
			}
		} finally {
			await task.destroy();
		}
	},
);

testEngines(
	'$name draws solid borders with independent sides and shared width units',
	async ({ engine }) => {
		const renderer = new engine.Renderer({ marginLeft: 32, marginTop: 24 });
		const row = new Row({
			width: 440,
			columnGap: 28,
			justifyContent: 'start',
		});
		const options: BorderSettings[] = [
			{ borderWidth: 7, borderColor: '#f00' },
			{ borderStyle: 'solid' },
			{ border: 'none', borderBottom: '5.5pt solid #0f0' },
			{
				borderRight: '6pt solid #00ffff80',
				borderBottom: '5.5pt solid #0f0',
				borderTop: 'none',
				border: '2pt solid #f00',
				borderWidth: 5.5,
				borderColor: '#00f',
			},
		];
		for (const border of options) {
			row.add(
				new Node({
					width: 88,
					height: 46,
					backgroundColor: '#eeeeee',
					...border,
				}),
			);
		}
		renderer.add(row);
		const { operations } = await firstPage(
			new Uint8Array(await renderPdf(renderer)),
		);
		const fills = pdfFills(operations);
		const defaultStroke = pdfStrokes(operations).find(
			({ color }) => color === '#000000',
		);
		if (defaultStroke) expect(defaultStroke.thickness).toBeCloseTo(1, 3);
		else
			expect(
				fills.some(
					({ color, bounds }) =>
						color === '#000000' && Math.abs(bounds[2] - bounds[0] - 1) < 0.005,
				),
			).toBe(true);
		const colored = fills.filter(
			({ color }) => !/^#([0-9a-f]{2})\1\1$/.test(color),
		);
		expect(colored.map(({ color }) => color).sort()).toEqual([
			'#0000ff',
			'#00ff00',
			'#00ff00',
			'#00ffff',
		]);
		const left = colored.find(({ color }) => color === '#0000ff');
		const right = colored.find(({ color }) => color === '#00ffff');
		assert(left && right);
		expect(left.bounds[0]).toBeCloseTo(380, 2);
		expect(left.bounds[2]).toBeCloseTo(385.5, 2);
		expect(right.bounds[0]).toBeCloseTo(462, 2);
		expect(right.bounds[2]).toBeCloseTo(468, 2);
		for (const bottom of colored.filter(({ color }) => color === '#00ff00')) {
			expect(bottom.bounds[1]).toBeCloseTo((297 * 72) / 25.4 - 70, 2);
			expect(bottom.bounds[3] - bottom.bounds[1]).toBeCloseTo(5.5, 2);
		}
	},
);

testEngines(
	'$name reserves border and padding space before paginating',
	async ({ engine }) => {
		for (const border of [false, true]) {
			const renderer = new engine.Renderer({
				marginTop: 0,
				marginBottom: 0,
				marginLeft: 32,
			});
			const pageHeight = renderer.pageHeight;
			renderer.add(new Node({ height: pageHeight - 56 }));
			renderer.add(
				new Column({
					width: 180,
					breakInside: 'avoid',
					paddingLeft: 5,
					paddingTop: 4,
					marginTop: 3,
					borderLeft: border ? '11pt solid #00f' : 'none',
					borderBottom: border ? '14pt solid #0f0' : 'none',
				}).add(new Text('MARKER', { width: 100, height: 45 })),
			);
			const { pages } = await extractPdfSnapshot(await renderPdf(renderer));
			expect(pages).toHaveLength(border ? 2 : 1);
			const marker = pages.at(-1)?.items.find(({ text }) => text === 'MARKER');
			assert(marker);
			expect(marker.x).toBeCloseTo(37 + (border ? 11 : 0), 1);
		}
	},
);

it('draws one jsPDF border per wrapped row fragment, not per line', async () => {
	const renderer = new jspdf.Renderer({ marginTop: 0, marginBottom: 0 });
	renderer.add(new Node({ height: 40 }));
	renderer.add(
		new Row({
			width: 180,
			flexWrap: 'wrap',
			borderTop: '18pt solid #f00',
			borderBottom: '32pt solid #0f0',
		}).add(
			...Array.from(
				{ length: 8 },
				(_, index) =>
					new Text(`ITEM ${index}`, {
						width: 120,
						height: 110,
					}),
			),
		),
	);
	const pdf = await renderPdf(renderer);
	const { pages } = await extractPdfSnapshot(pdf.slice(0));
	expect(pages.map(({ items }) => items.map(({ text }) => text))).toEqual([
		['ITEM 0', 'ITEM 1', 'ITEM 2', 'ITEM 3', 'ITEM 4', 'ITEM 5'],
		['ITEM 6', 'ITEM 7'],
	]);
	const { operations } = await firstPage(new Uint8Array(pdf));
	expect(
		pdfFills(operations).filter(({ color }) => color === '#ff0000'),
	).toHaveLength(1);
	expect(
		pdfFills(operations).filter(({ color }) => color === '#00ff00'),
	).toHaveLength(1);
});

testEngines('$name reports invalid border shorthand', async ({ engine }) => {
	const renderer = new engine.Renderer();
	renderer.add(new Node({ height: 20, border: '2pt solid #xyz' }));
	const { pdf, diagnostics } = await renderer.toArrayBuffer();
	expect(pdf).toBeNull();
	expect(diagnostics.errors).toMatchObject([
		{
			code: 'render-failed',
			message: expect.stringContaining('Invalid border shorthand'),
		},
	]);
});
