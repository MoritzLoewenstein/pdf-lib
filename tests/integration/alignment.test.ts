import assert from 'node:assert/strict';
import { OPS, Util } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { expect, it } from 'vitest';
import {
	Delta,
	H1,
	Node,
	type NodeSettings,
	Page,
	PageBreak,
	Ref,
	Row,
	type RowSettings,
	Text,
	type TextSettings,
} from '../../index.ts';
import * as jspdf from '../../jspdf.ts';
import { textOrientationCase } from '../../playground/cases/text-orientation.ts';
import * as typst from '../../typst.ts';
import { Renderer } from '../../typst.ts';
import { extractPdfSnapshot } from '../regression/extract-pdf-snapshot.ts';
import { renderPdf } from '../render-pdf.ts';

import { firstPage, testEngines } from './helpers.ts';

function alignmentFixture(engine: string, lineHeight?: number) {
	const Backend = engine === 'jsPDF' ? jspdf.Renderer : typst.Renderer;
	const renderer = new Backend({ lineHeight });
	let boxCount = 0;
	return {
		row(settings: TextSettings[], text = 'LABEL') {
			const cells = settings.map(
				(s): TextSettings => ({
					width: 90,
					fontSize: 14,
					paddingLeft: 8,
					paddingRight: 8,
					paddingTop: 4,
					paddingBottom: 12,
					backgroundColor: '#c6e4ff',
					...s,
				}),
			);
			const row: RowSettings = {
				width: 300,
				alignItems: 'start',
				marginBottom: 8,
			};
			renderer.add(new Row(row).add(...cells.map((s) => new Text(text, s))));
			boxCount += settings.length;
		},
		async boxes() {
			const {
				items,
				operations: { fnArray, argsArray },
			} = await firstPage(new Uint8Array(await renderPdf(renderer)));
			let matrix = [1, 0, 0, 1, 0, 0];
			const stack: number[][] = [];
			const boxes = fnArray
				.flatMap((op, i) => {
					const args = argsArray[i];
					if (op === OPS.save) stack.push(matrix);
					else if (op === OPS.restore) {
						const saved = stack.pop();
						assert(saved);
						matrix = saved;
					} else if (op === OPS.transform)
						matrix = Util.transform(matrix, args);
					else if (op === OPS.constructPath && args[0] === OPS.fill) {
						const bounds = [Infinity, Infinity, -Infinity, -Infinity];
						Util.axialAlignedBoundingBox(args[2], matrix, bounds);
						const [left, bottom, right, top] = bounds;
						const lines = items
							.filter(
								({ str, transform: [, , , , x, y] }) =>
									str.trim() &&
									x >= left &&
									x <= right &&
									y >= bottom &&
									y <= top,
							)
							.map(({ str, width, transform: [a, b, , , x, y] }) => ({
								str,
								width,
								x: x - left,
								y: top - y,
								a,
								b,
							}));
						return [{ width: right - left, height: top - bottom, lines }];
					}
					return [];
				})
				.slice(1); // Drop the page background.
			expect(boxes).toHaveLength(boxCount);
			return boxes;
		},
	};
}

const textAlignments = ['left', 'center', 'right'] as const;
const contentAlignments = ['start', 'center', 'end'] as const;

testEngines(
	'$name aligns stretched text within the full row height with and without links',
	async ({ engine }) => {
		const renderer = new engine.Renderer({ margin: 0 });
		for (const href of [undefined, 'https://example.org/']) {
			const labels = contentAlignments.map(
				(alignContent) =>
					new Text('A', { width: 60, minHeight: 30, alignContent, href }),
			);
			for (const size of [{ height: 100 }, { minHeight: 100 }, {}]) {
				const row = new Row(
					[...labels, new Node({ width: 40, height: 80 })],
					size,
				);
				renderer.add(new Page([row]));
			}
		}
		const { pages } = await extractPdfSnapshot(await renderPdf(renderer));
		expect(pages).toHaveLength(6);
		for (const [i, page] of pages.entries()) {
			const [start, middle, end] = page.items.filter((item) =>
				item.text.trim(),
			);
			const extra = (i % 3 === 2 ? 80 : 100) - 12 * 1.4;
			expect(start.y - middle.y).toBeCloseTo(extra / 2, 1);
			expect(start.y - end.y).toBeCloseTo(extra, 1);
		}
	},
);

testEngines(
	'$name aligns sideways text at its allocated height',
	async ({ engine }) => {
		for (const textAlign of textAlignments) {
			const renderer = new engine.Renderer({ size: [180, 120], margin: 10 });
			const label = (size: NodeSettings) =>
				new Text('Hi', {
					...size,
					writingMode: 'sideways-lr',
					width: 70,
					padding: [4, 8, 12, 6],
					textAlign,
				});
			renderer.add(
				new Page([label({ height: 100 })]),
				new Page([label({ minHeight: 100 })]),
				new Page([label({ flex: 1 })], { height: 100 }),
				label({ fillLastPage: true }),
			);
			const { pages } = await extractPdfSnapshot(await renderPdf(renderer));
			expect(pages).toHaveLength(4);
			for (const page of pages.slice(1))
				expect(page.items[0].y).toBeCloseTo(pages[0].items[0].y, 1);
		}
	},
);

it.each(['jsPDF', 'Typst'])(
	'%s aligns all nine combinations against the physical padding',
	async (engine) => {
		const pdf = alignmentFixture(engine);
		// Measure the native single-line box and baseline independently of box alignment.
		pdf.row([{}]);
		for (const writingMode of ['horizontal-tb', 'sideways-lr'] as const) {
			for (const alignContent of contentAlignments) {
				pdf.row(
					textAlignments.map((textAlign) => ({
						writingMode,
						alignContent,
						textAlign,
						height: 90,
					})),
				);
			}
		}
		const [natural, ...matrix] = await pdf.boxes();
		const lineHeight = natural.height - 4 - 12;
		const baseline = natural.lines[0].y - 4;
		// A 1.4em line removes 0.012em from each side of the 1.424em font box.
		expect(baseline).toBeCloseTo(14 * 1.012, 2);
		expect(lineHeight - baseline).toBeCloseTo(14 * 0.388, 2);
		for (const [i, box] of matrix.entries()) {
			const rotated = i >= 9;
			const along = (i % 3) / 2;
			const across = Math.floor((i % 9) / 3) / 2;
			expect(box.lines.map((line) => line.str)).toEqual(['LABEL']);
			const [{ a, b, x, y, width }] = box.lines;
			expect(rotated ? a : b).toBeCloseTo(0);
			expect(rotated ? b : a).toBeGreaterThan(0);
			const expectedX = rotated
				? 8 + baseline + across * (box.width - 16 - lineHeight)
				: 8 + along * (box.width - 16 - width);
			const expectedY = rotated
				? box.height - 12 - along * (box.height - 4 - 12 - width)
				: 4 + baseline + across * (box.height - 4 - 12 - lineHeight);
			// PDF.js glyph advances can differ slightly from the layout engine's font metrics.
			expect(Math.abs(x - expectedX), `cell ${i} X`).toBeLessThan(0.8);
			expect(Math.abs(y - expectedY), `cell ${i} Y`).toBeLessThan(0.8);
		}
	},
);

it.each(['jsPDF', 'Typst'])(
	'%s preserves alignment defaults and uses only available space',
	async (engine) => {
		const pdf = alignmentFixture(engine);
		const height = 90;
		pdf.row(
			[undefined, 'start' as const].map((alignContent) => ({
				height,
				alignContent,
			})),
		);
		pdf.row(
			[undefined, 'center' as const].map((alignContent) => ({
				height,
				writingMode: 'sideways-lr',
				alignContent,
			})),
		);
		pdf.row(contentAlignments.map((alignContent) => ({ alignContent })));
		pdf.row(
			contentAlignments.map((alignContent, i) => ({
				width: 'fit-content',
				writingMode: 'sideways-lr',
				textAlign: textAlignments[i],
				alignContent,
				height,
			})),
		);
		pdf.row(
			contentAlignments.map((alignContent) => ({
				minHeight: 62,
				alignContent,
			})),
		);
		pdf.row(
			contentAlignments.map((alignContent) => ({
				minHeight: 25,
				alignContent,
			})),
			'LONG\nSHORT',
		);
		for (const writingMode of ['horizontal-tb', 'sideways-lr'] as const) {
			pdf.row(
				contentAlignments.map((alignContent) => ({
					height,
					textAlign: 'center',
					writingMode,
					alignContent,
				})),
				'LONG\nSHORT',
			);
		}
		const boxes = await pdf.boxes();
		for (const start of [0, 2]) {
			const [implicit, explicit] = boxes.slice(start, start + 2);
			expect(implicit.lines[0].x).toBeCloseTo(explicit.lines[0].x, 1);
			expect(implicit.lines[0].y).toBeCloseTo(explicit.lines[0].y, 1);
		}
		const [naturalTop, naturalMiddle, naturalBottom] = boxes.slice(4, 7);
		for (const box of [naturalMiddle, naturalBottom])
			expect(box.lines[0].y).toBeCloseTo(naturalTop.lines[0].y, 1);
		for (const [i, box] of boxes.slice(7, 10).entries()) {
			// Both axes have 16 pt total padding, so rotation should preserve the natural thickness.
			expect(box.width).toBeCloseTo(naturalTop.height, 0);
			expect(box.height).toBeCloseTo(90, 0);
			expect(box.lines[0].x).toBeCloseTo(boxes[7].lines[0].x, 0);
			const [{ y, width }] = box.lines;
			expect(
				Math.abs(y - (box.height - 12 - (i * (box.height - 16 - width)) / 2)),
			).toBeLessThan(0.8);
		}
		for (const [i, box] of boxes.slice(10, 13).entries()) {
			expect(box.height).toBeCloseTo(62, 0);
			expect(box.lines[0].y - naturalTop.lines[0].y).toBeCloseTo(
				(i * (box.height - naturalTop.height)) / 2,
				1,
			);
		}
		const grown = boxes.slice(13, 16);
		for (const box of grown) {
			expect(box.height).toBeGreaterThan(25);
			expect(box.lines.map((line) => line.str)).toEqual(['LONG', 'SHORT']);
			for (const [i, line] of box.lines.entries())
				expect(line.y).toBeCloseTo(grown[0].lines[i].y, 1);
		}
		for (const start of [16, 19]) {
			const rotated = start === 19;
			const [top, middle, bottom] = boxes.slice(start, start + 3).map((box) => {
				expect(box.lines.map((line) => line.str)).toEqual(['LONG', 'SHORT']);
				return box.lines.map((line) => ({
					across: rotated ? line.x : line.y,
					along: rotated ? line.y : line.x,
				}));
			});
			for (const [i, line] of top.entries()) {
				const movement = bottom[i].across - line.across;
				expect(line.across).toBeGreaterThan(rotated ? 8 : 4);
				const across = rotated ? boxes[start].width : boxes[start].height;
				expect(movement).toBeCloseTo(across - grown[0].height, 0);
				expect(middle[i].across - line.across).toBeCloseTo(movement / 2, 1);
				expect(middle[i].along).toBeCloseTo(line.along, 1);
				expect(bottom[i].along).toBeCloseTo(line.along, 1);
			}
			if (rotated) {
				const { height, lines } = boxes[start];
				for (const { y, width } of lines)
					expect(Math.abs(y - width / 2 - (height + 4 - 12) / 2)).toBeLessThan(
						0.8,
					);
			}
			expect(middle[1].across - middle[0].across).toBeCloseTo(
				top[1].across - top[0].across,
				1,
			);
			expect(bottom[1].across - bottom[0].across).toBeCloseTo(
				top[1].across - top[0].across,
				1,
			);
		}
	},
);

it.each(['jsPDF', 'Typst'])(
	'%s aligns individual lines of a wrapped bottom-to-top paragraph',
	async (engine) => {
		const pdf = alignmentFixture(engine);
		pdf.row(
			textAlignments.map((textAlign) => ({
				textAlign,
				writingMode: 'sideways-lr',
				alignContent: 'center',
				fontSize: 11,
				height: 132,
			})),
			'Lorem ipsum dolor sit amet, consectetur adipiscing elit. Sed do eiusmod tempor.',
		);
		const boxes = await pdf.boxes();
		const [left] = boxes;
		expect(left.lines.map((line) => line.str.trim()).join(' ')).toBe(
			'Lorem ipsum dolor sit amet, consectetur adipiscing elit. Sed do eiusmod tempor.',
		);
		expect(left.lines).toHaveLength(4);
		for (const [column, box] of boxes.entries()) {
			expect(box.lines.map((line) => line.str)).toEqual(
				left.lines.map((line) => line.str),
			);
			for (const [i, { x, y, width }] of box.lines.entries()) {
				const anchor = y - (width * column) / 2;
				const expected = box.height - 12 - ((box.height - 4 - 12) * column) / 2;
				// PDF.js may include the wrap-boundary space in the extracted advance.
				expect(
					Math.abs(anchor - expected),
					`${textAlignments[column]} line ${i + 1}`,
				).toBeLessThan(2.8);
				expect(x).toBeCloseTo(left.lines[i].x, 1);
			}
		}
	},
);

testEngines(
	'$name keeps trimmed reference links inside their text boxes',
	async ({ engine }) => {
		const renderer = new engine.Renderer({
			margin: 0,
			fontSize: 20,
			lineHeight: 2,
			textBox: 'trim-both cap alphabetic',
		}).add(
			new Text(Ref.titleLink('#intro'), { width: 60 }),
			new Text(['P ', Ref.pageLink('#intro')]),
			new Text('NEXT'),
			new PageBreak(),
			new H1('FIRST LAST', { id: 'intro' }),
		);
		const { items, annotations } = await firstPage(
			new Uint8Array(await renderPdf(renderer)),
		);
		const baseline = (word: string) => {
			const item = items.find((item) => item.str.trim() === word);
			assert(item);
			return item.transform[5];
		};
		expect(baseline('FIRST') - baseline('LAST')).toBeCloseTo(40);
		expect(baseline('LAST') - baseline('NEXT')).toBeCloseTo(26.4);
		const links = annotations
			.map(({ rect }) => rect)
			.sort((a, b) => b[3] - a[3]);
		expect(links).toHaveLength(3);
		expect(links[0][3]).toBeCloseTo(baseline('FIRST') + 13.2);
		expect(links[0][1]).toBeGreaterThanOrEqual(links[1][3] - 0.01);
		expect(links[1][1]).toBeCloseTo(baseline('LAST'));
		expect(links[2][3]).toBeCloseTo(baseline('LAST'));
		expect(links[2][1]).toBeCloseTo(baseline('NEXT') + 13.2);
	},
);

testEngines(
	'$name falls back to the typographic ascender for missing cap and x heights',
	async ({ engine }) => {
		const renderer = new engine.Renderer({ fontPreset: 'none', fontSize: 20 });
		await renderer.addFont(
			new URL('../fixtures/DejaVuSans.ttf', import.meta.url).href,
		);
		for (const textBox of [
			'cap alphabetic',
			'ex alphabetic',
			'text alphabetic',
		] as const) {
			const { height } = await renderer.measure(new Text('Hx', { textBox }));
			// DejaVu Sans has an OS/2 ascender of 1556 and 2048 units per em.
			expect(height).toBeCloseTo((20 * 1556) / 2048);
		}
	},
);

it('Typst links a trimmed title as one box only when the full reference fits', async () => {
	const reference = [
		'See ',
		Ref.titleLink('#intro'),
		' ',
		Ref.pageLink('#intro'),
	];
	const renderer = new Renderer({
		fontSize: 20,
		lineHeight: 2,
		textBox: 'cap alphabetic',
	}).add(
		new Text(reference, { width: 200 }),
		// The title alone fits in 110 pt, but the prefix pushes LAST to line two.
		new Text(reference, { width: 110 }),
		new PageBreak(),
		new H1('FIRST LAST', { id: 'intro' }),
	);
	const { annotations, items } = await firstPage(
		new Uint8Array(await renderPdf(renderer)),
	);
	const links = annotations
		.map(({ rect }) => rect)
		.sort((a, b) => b[3] - a[3] || a[0] - b[0]);
	expect(links).toHaveLength(5);
	for (const rect of links) expect(rect[3] - rect[1]).toBeCloseTo(13.2);
	const prefixes = items.filter((item) => item.str.trim() === 'See');
	expect(links[0][0]).toBeGreaterThan(
		prefixes[0].transform[4] + prefixes[0].width - 0.01,
	);
	expect(links[0][1]).toBeCloseTo(links[1][1]);
	expect(links[2][1]).toBeCloseTo(prefixes[1].transform[5]);
	expect(links[2][1] - links[3][1]).toBeCloseTo(40);
	expect(links[3][1]).toBeCloseTo(links[4][1]);
});

it.each(['jsPDF', 'Typst'])(
	'%s trims textBox edges without changing wrapped baseline spacing',
	async (engine) => {
		const pdf = alignmentFixture(engine);
		pdf.row([
			{ textBox: 'trim-both cap alphabetic' },
			{ textBox: 'trim-both ex text' },
			{ textBox: 'trim-both text alphabetic' },
		]);
		pdf.row(
			[1.2, 2].map((lineHeight) => ({
				width: 58,
				fontSize: 10,
				lineHeight,
				textBox: 'trim-both cap alphabetic',
			})),
			'FIRST SECOND',
		);
		pdf.row(
			[
				{ textBoxTrim: 'trim-start', textBoxEdge: 'cap alphabetic' },
				{ textBox: 'trim-both cap alphabetic', textBoxTrim: 'trim-end' },
				{ textBoxEdge: 'cap alphabetic' },
			],
			'FIRST\nSECOND',
		);
		const [cap, ex, baseline, tight, loose, start, end, normal] =
			await pdf.boxes();
		for (const [box, top, bottom] of [
			[start, 0.66, 0.388],
			[end, 1.012, 0],
			[normal, 1.012, 0.388],
		] as const) {
			expect(box.lines[0].y - 4).toBeCloseTo(14 * top, 2);
			expect(box.lines[1].y - box.lines[0].y).toBeCloseTo(19.6, 2);
			expect(box.height - 12 - box.lines[1].y).toBeCloseTo(14 * bottom, 2);
		}
		// The variable and static Source Sans faces differ by one font unit at x-height.
		for (const [box, top, bottom] of [
			[cap, 0.66, 0],
			[ex, 0.486, 0.4],
			[baseline, 1.024, 0],
		] as const) {
			expect(Math.abs(box.lines[0].y - 4 - 14 * top)).toBeLessThan(0.015);
			expect(box.height - 12 - box.lines[0].y).toBeCloseTo(14 * bottom, 2);
		}
		for (const [box, advance] of [
			[tight, 12],
			[loose, 20],
		] as const) {
			expect(box.lines[1].y - box.lines[0].y).toBeCloseTo(advance, 2);
			expect(box.height - 16).toBeCloseTo(6.6 + advance, 2);
		}
	},
);

it.each(['jsPDF', 'Typst'])(
	'%s splits positive and negative leading evenly across wrapped lines',
	async (engine) => {
		for (const [factor, expected] of [
			[1, 10],
			[1.3, 13],
			[1.6, 16],
		]) {
			const pdf = alignmentFixture(engine, factor);
			const text = 'FIRST SECOND';
			pdf.row(
				[
					{ width: 58, fontSize: 10 },
					{ width: 58, fontSize: 10, textBox: 'trim-both text' },
				],
				text,
			);
			pdf.row(
				[
					{
						writingMode: 'sideways-lr',
						textAlign: 'center',
						fontSize: 10,
						height: 58,
					},
				],
				text,
			);
			const [horizontal, trimmed, rotated] = await pdf.boxes();
			for (const box of [horizontal, trimmed, rotated])
				expect(box.lines.map((line) => line.str.trim())).toEqual([
					'FIRST',
					'SECOND',
				]);
			expect(horizontal.lines[1].y - horizontal.lines[0].y).toBeCloseTo(
				expected,
				2,
			);
			expect(rotated.lines[1].x - rotated.lines[0].x).toBeCloseTo(expected, 2);
			expect(horizontal.height - 16).toBeCloseTo(2 * expected, 2);
			expect(horizontal.lines[0].y - 4).toBeCloseTo(expected / 2 + 3.12, 2);
			expect(trimmed.height - 16).toBeCloseTo(14.24 + expected, 2);
			expect(trimmed.lines[0].y - 4).toBeCloseTo(10.24, 2);
			expect(trimmed.lines[1].y - trimmed.lines[0].y).toBeCloseTo(expected, 2);
		}
	},
);

it.each([1.3, 1.6])(
	'uses the requested spacing for wrapped Typst Delta text at factor %s',
	async (factor) => {
		const renderer = new Renderer();
		renderer.add(
			new Delta([{ insert: 'FIRST SECOND\n' }], {
				width: 58,
				fontSize: 10,
				lineHeight: factor,
			}),
		);
		const { items } = await firstPage(
			new Uint8Array(await renderPdf(renderer)),
		);
		const lines = items.filter((item) => item.str.trim());
		expect(lines.map((item) => item.str.trim())).toEqual(['FIRST', 'SECOND']);
		expect(lines[0].transform[5] - lines[1].transform[5]).toBeCloseTo(
			10 * factor,
			2,
		);
	},
);

it('jsPDF justifies rotated wrapped lines to the padded height except the last', async () => {
	const pdf = alignmentFixture('jsPDF');
	const text =
		'Lorem ipsum dolor sit amet, consectetur adipiscing elit. Sed do eiusmod tempor.';
	pdf.row(
		(['left', 'justify'] as const).map((textAlign) => ({
			textAlign,
			writingMode: 'sideways-lr',
			fontSize: 11,
			height: 132,
		})),
		text,
	);
	const [left, justified] = await pdf.boxes();
	expect(left.lines).toHaveLength(4);
	for (const [i, control] of left.lines.entries()) {
		// PDF.js may extract widely spaced words as separate items on the same baseline.
		const line = justified.lines.filter(
			(item) => Math.abs(item.x - control.x) < 0.1,
		);
		expect(
			line
				.map((item) => item.str.trim())
				.join(' ')
				.replace(/\s+/g, ' '),
		).toBe(control.str.trim());
		const start = Math.max(...line.map((item) => item.y));
		const end = Math.min(...line.map((item) => item.y - item.width));
		expect(start).toBeCloseTo(justified.height - 12, 0);
		if (i < left.lines.length - 1) {
			expect(end).toBeCloseTo(4, 0);
			expect(control.y - control.width - end).toBeGreaterThan(5);
		} else {
			expect(end).toBeCloseTo(control.y - control.width, 1);
		}
	}
});

testEngines(
	'$name keeps a rotated label on one line when it sets the row height',
	async ({ engine }) => {
		const renderer = new engine.Renderer({ marginBottom: 24, marginLeft: 24 });
		const text = 'UBERSICHT UBER DIE ABMESSUNGEN';
		const row = new Row({
			width: 501,
			justifyContent: 'start',
			columnGap: 8,
			alignItems: 'stretch',
		});
		row.add(
			new Text(text, {
				width: 40,
				paddingLeft: 4,
				paddingRight: 4,
				paddingTop: 6,
				paddingBottom: 12,
				fontSize: 9,
				fontWeight: 'bold',
				textAlign: 'center',
				writingMode: 'sideways-lr',
				alignSelf: 'stretch',
			}),
		);
		row.add(
			new Node({
				width: 453,
				minHeight: 140,
			}),
		);
		renderer.add(row);

		const { items } = await firstPage(
			new Uint8Array(await renderPdf(renderer)),
		);
		const lines = items.filter(({ str }) => str.trim());
		expect(lines.map(({ str }) => str.trim())).toEqual([text]);
		expect(lines[0].transform[1]).toBeGreaterThan(0);
		// The text plus padding needs more height than the neighbor's minimum.
		expect(lines[0].width).toBeGreaterThan(140 - 18);
	},
);

testEngines(
	'$name keeps the complete orientation example visible on the page',
	async ({ engine }) => {
		const renderer = new engine.Renderer({
			lang: 'en',
			marginTop: 0,
			marginBottom: 24,
			marginLeft: 24,
		});
		await textOrientationCase.build(renderer);
		const { pageCount, pages } = await extractPdfSnapshot(
			await renderPdf(renderer),
		);
		expect(pageCount).toBe(1);
		const page = pages[0];
		const anchors = page.items.filter(({ text }) => text === 'BOTTOM TO TOP');
		expect(anchors).toHaveLength(3);
		expect(anchors[0].y).toBeLessThan(anchors[1].y);
		expect(anchors[1].y).toBeLessThan(anchors[2].y);

		const labels = page.items.filter(({ text }) =>
			/^(A GUIDE|SIZES)/.test(text),
		);
		expect(labels.map(({ text }) => text.trim())).toEqual([
			'A GUIDE TO PRINTED PAGE',
			'SIZES',
			'A GUIDE TO PRINTED PAGE SIZES',
		]);
		// With 18 pt of vertical padding, the whole label cannot fit the 140 pt box.
		expect(labels[2].width).toBeGreaterThan(140 - 18);
		expect(labels[2].width).toBeLessThan(220 - 18);
		for (const item of page.items) {
			expect(item.x).toBeGreaterThanOrEqual(0);
			expect(item.y).toBeGreaterThanOrEqual(0);
			expect(item.x).toBeLessThan(page.width);
			expect(item.y).toBeLessThan(page.height);
		}
	},
);
