import { Column, PageBreak, Row, Text } from '../../index.ts';
import { label, masthead, paperlab } from './paperlab.ts';
import type { PdfTestCase } from './types.ts';

const ink = '#103c43';
const mint = '#b8f2df';
const fontSize = 20;
const heights = [1, 1.4, 1.8];
const trims = ['none', 'trim-start', 'trim-end', 'trim-both'] as const;
const edges = [
	'auto',
	'text',
	'text text',
	'text alphabetic',
	'cap text',
	'cap alphabetic',
	'ex text',
	'ex alphabetic',
] as const;
const boxes = [
	['normal', 'Full line boxes'],
	['trim-both text', 'Ascender to descender'],
	['trim-both cap text', 'Cap height to descender'],
	['trim-both cap alphabetic', 'Cap height to baseline'],
	['trim-both ex text', 'x-height to descender'],
	['trim-both ex alphabetic', 'x-height to baseline'],
	['trim-both text alphabetic', 'Ascender to baseline'],
] as const;

export const lineHeightCase: PdfTestCase = {
	name: 'line-height',
	description:
		'Compare line heights, then try every textBoxTrim and textBoxEdge pair.',
	build(renderer) {
		const width = paperlab(renderer, 'TYPE     /     LINE BOXES', ink);
		const row = { width, gap: 10, alignItems: 'center' } as const;
		const sample = { flex: 1, textAlign: 'center', color: ink } as const;
		renderer.add(
			masthead(
				width,
				'Line height & trim',
				'Read across to change the distance between baselines. Read down to change the edges of the shaded box.',
				ink,
				mint,
				'Ag',
			),
			new Row(
				[
					label('textBox', { width: 158, color: ink, fontSize: 14 }),
					...heights.map((lineHeight) =>
						label(
							`lineHeight: ${lineHeight.toFixed(1)}\n${fontSize * lineHeight} pt`,
							sample,
						),
					),
				],
				{ ...row, marginBottom: 6 },
			),
			...boxes.map(
				([textBox, caption]) =>
					new Row(
						[
							new Column(
								[
									label(textBox, { color: ink, fontSize: 12 }),
									new Text(caption, { color: '#46666a', fontSize: 11 }),
								],
								{ width: 158 },
							),
							...heights.map(
								(lineHeight) =>
									new Text('Type\nAgxy', {
										...sample,
										fontSize,
										lineHeight,
										textBox,
										backgroundColor: lineHeight === 1.4 ? mint : '#e5f4f1',
									}),
							),
						],
						{ ...row, borderTop: '0.5pt solid #afcfc9', padding: [7, 0] },
					),
			),
			new Text(
				'Source Sans 3 at 20 pt, without padding. The green column uses the default line height. Notice how the T and the tail of the y can extend beyond the shaded box.',
				{ color: ink, fontSize: 12, marginTop: 10 },
			),
			new PageBreak(),
			masthead(
				width,
				'Trim each side',
				'Columns set textBoxTrim. Rows set textBoxEdge. Every sample uses 16 pt type with a line height of 1.8.',
				ink,
				mint,
				'Ag',
			),
			new Row(
				[
					label('textBoxEdge', { width: 110, color: ink }),
					...trims.map((trim) => label(trim, sample)),
				],
				{ ...row, marginBottom: 6 },
			),
			...edges.map(
				(textBoxEdge) =>
					new Row(
						[
							label(textBoxEdge, { width: 110, color: ink }),
							...trims.map(
								(textBoxTrim) =>
									new Text('Type\nAgxy', {
										...sample,
										fontSize: 16,
										lineHeight: 1.8,
										textBoxTrim,
										textBoxEdge,
										backgroundColor:
											textBoxTrim === 'trim-both' ? mint : '#e5f4f1',
									}),
							),
						],
						{ ...row, borderTop: '0.5pt solid #afcfc9', padding: [5, 0] },
					),
			),
			new Text(
				'The first three rows match because they all use the ascender and descender.',
				{ color: ink, fontSize: 12, marginTop: 10 },
			),
		);
	},
};
