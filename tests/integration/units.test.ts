import { expect, expectTypeOf, it } from 'vitest';
import {
	Node,
	type NodeSettings,
	points,
	Ref,
	Text,
	type TextSettings,
} from '../../index.ts';
import type * as jspdf from '../../jspdf.ts';
import { Renderer as JsPdfRenderer } from '../../jspdf.ts';
import type * as typst from '../../typst.ts';
import { deltaToTypst } from '../../typst-util.ts';
import { extractPdfSnapshot } from '../regression/extract-pdf-snapshot.ts';
import { renderPdf } from '../render-pdf.ts';

import { firstPage, pdfFills, testEngines } from './helpers.ts';

it('requires an integer minimum page digit count', () => {
	for (const minDigits of [1.5, 0, -1, NaN, Infinity])
		expect(() => Ref.page({ minDigits })).toThrow(/minDigits/);
});

it('restricts node settings to declared keys in both engines', () => {
	expectTypeOf<string>().not.toExtend<keyof NodeSettings>();
	expectTypeOf<string>().not.toExtend<TextSettings['fontWeight']>();
	expectTypeOf<jspdf.Renderer['toArrayBuffer']>().toEqualTypeOf<
		typst.Renderer['toArrayBuffer']
	>();
	expectTypeOf<jspdf.Renderer['addFont']>().toEqualTypeOf<
		typst.Renderer['addFont']
	>();
});

it('converts absolute lengths without creating a renderer', () => {
	expect(points('25.4mm')).toBeCloseTo(72);
	expect(points('96px')).toBe(72);
	expect(points('25.4 mm')).toBeNaN();
	expect(points('96\tpx')).toBeNaN();
	expect(points(['4pt'] as never)).toBeNaN();
});

it('configures jsPDF to draw directly in PDF points', () => {
	expect(new JsPdfRenderer().doc.internal.scaleFactor).toBe(1);
});

testEngines(
	'$name exposes mixed page and node lengths in points and preserves them in the PDF',
	async ({ engine }) => {
		const renderer = new engine.Renderer({
			size: ['4in', '12.7cm'],
			margin: ['2pc', '24px', 0, '12.7mm'],
			marginBottom: 12,
		});
		expect(renderer.pageWidth).toBeCloseTo(288, 5);
		expect(renderer.pageHeight).toBeCloseTo(360, 5);
		expect(renderer.contentWidth).toBeCloseTo(234, 5);
		expect(renderer.totalPageMargins).toBeCloseTo(36, 5);
		const mixed = new Text('Mixed', {
			width: '50.8mm',
			height: '96px',
			paddingLeft: '1pc',
			fontSize: '16px',
		});
		renderer.add(mixed);
		renderer.add(
			new Text('Points', {
				width: 144,
				height: 72,
				paddingLeft: 12,
				fontSize: 12,
			}),
		);
		const { pages } = await extractPdfSnapshot(await renderPdf(renderer));
		const measured = await renderer.measure(mixed);
		expect(measured.width).toBeCloseTo(144, 5);
		expect(measured.totalHeight).toBeCloseTo(72, 5);
		expect(pages).toHaveLength(1);
		expect(pages[0]).toMatchObject({ width: 288, height: 360 });
		const labels = pages[0].items.filter(({ text }) => text.trim());
		expect(labels).toMatchObject([
			{ text: 'Mixed', x: 48, height: 12 },
			{ text: 'Points', x: 48, height: 12 },
		]);
		expect(labels[0].y - labels[1].y).toBeCloseTo(72, 1);
	},
);

testEngines(
	'$name renders absolute units and bare points on the same page',
	async ({ engine }) => {
		const renderer = new engine.Renderer({
			marginLeft: '0.5in',
			marginTop: '12px',
		});
		renderer.add(
			new Node({
				width: '2in',
				minHeight: 45,
				backgroundColor: '#ff0000',
			}),
		);
		renderer.add(
			new Node({
				width: 144,
				height: '60px',
				backgroundColor: '#ff0000',
			}),
		);
		const { operations } = await firstPage(
			new Uint8Array(await renderPdf(renderer)),
		);
		const boxes = pdfFills(operations).filter(
			({ color }) => color === '#ff0000',
		);
		expect(boxes).toHaveLength(2);
		for (const {
			bounds: [left, bottom, right, top],
		} of boxes) {
			expect(left).toBeCloseTo(36, 3);
			expect(right - left).toBeCloseTo(144, 3);
			expect(top - bottom).toBeCloseTo(45, 3);
		}
		expect(boxes[0].bounds[3]).toBeCloseTo(841.89 - 9, 2);
		expect(boxes[1].bounds[3]).toBeCloseTo(boxes[0].bounds[1], 3);
	},
);

it('uses node text option names, point units, and a 12 pt base in deltaToTypst', () => {
	const ops = [
		{ insert: 'Heading' },
		{ insert: '\n', attributes: { header: 1 } },
		{ insert: 'Label', attributes: { underline: true } },
	];
	const options = {
		fontFamily: 'DejaVu Sans',
		color: '#ff0000',
		textAlign: 'justify',
		lineHeight: 1.5,
	} as const;
	const source = deltaToTypst(ops, {
		...options,
		fontSize: '16px',
		textDecorationThickness: '0.125pc',
	});
	expect(source).toBe(
		deltaToTypst(ops, {
			...options,
			fontSize: 12,
			textDecorationThickness: 1.5,
		}),
	);
	expect(deltaToTypst(ops, { ...options, textDecorationThickness: 1.5 })).toBe(
		source,
	);
	expect(source).toContain('font: ("DejaVu Sans",');
	expect(source).toContain('size: 12pt');
	expect(source).toContain('fill: rgb(255, 0, 0)');
	expect(source).toContain('justify: true');
	expect(source).toContain('text.size * 1.5');
	expect(source).toContain('stroke: 1.5pt');
});
