import { Column, Delta, Row, Text } from '../../index.ts';
import { exampleImage } from './example-image.ts';
import { label, masthead, paperlab } from './paperlab.ts';
import type { PdfTestCase } from './types.ts';

const red = '#952e26';
const peach = '#ffe3ce';
const ink = '#301c2b';

export const deltaNodeCase: PdfTestCase = {
	name: 'delta-node',
	description:
		'Inline styles, nested lists, links and embedded images from Quill Delta operations.',
	build(renderer) {
		const width = paperlab(renderer, 'RICH TEXT     /     QUILL DELTA', red);
		const embedWidth = 225;
		const padding = 12;
		const body = {
			color: ink,
			fontSize: 13,
			lineHeight: 1.32,
			linkStyle: { color: red },
		} as const;
		renderer.add(
			masthead(
				width,
				'Quill Delta rich text',
				'A print brief built from text, list and image operations.',
				red,
				peach,
				'¶',
			),
			label('01    /    INLINE STYLES', { color: red, marginBottom: 8 }),
			new Delta(
				{
					ops: [
						{ insert: 'The Fold ', attributes: { bold: true } },
						{ insert: 'is a limited edition of ' },
						{ insert: 'paper birds', attributes: { cursive: true } },
						{ insert: ' in ' },
						{ insert: 'four inks', attributes: { underline: true } },
						{ insert: '.\n' },
						{ insert: 'Read the ' },
						{
							insert: 'Quill Delta guide',
							attributes: {
								link: 'https://quilljs.com/docs/delta',
								underline: true,
							},
						},
						{ insert: ' to see how each style attaches to a run of text.' },
					],
				},
				{
					...body,
					width,
					fontSize: 16,
					padding: 16,
					backgroundColor: peach,
					borderLeft: `5pt solid ${red}`,
					marginBottom: 24,
				},
			),
			new Row(
				[
					new Column(
						[
							label('02    /    NESTED LISTS', { color: red }),
							label('Before printing', {
								fontSize: 23,
								marginTop: 10,
								marginBottom: 7,
							}),
							new Delta(
								{
									ops: [
										{ insert: 'Set the title in bold.' },
										{ insert: '\n', attributes: { list: 'ordered' } },
										{
											insert:
												'Print a proof at full size. Look for the four crop marks before trimming the paper to a square.',
										},
										{ insert: '\n', attributes: { list: 'ordered' } },
										{ insert: 'Keep one uncut copy.' },
										{
											insert: '\n',
											attributes: { list: 'ordered', indent: 1 },
										},
										{ insert: 'Archive the working files.' },
										{ insert: '\n', attributes: { list: 'bullet' } },
										{ insert: 'Include the ' },
										{
											insert: 'source format',
											attributes: {
												link: 'https://quilljs.com/docs/guides/designing-the-delta-format',
												bold: true,
											},
										},
										{ insert: '\n', attributes: { list: 'bullet', indent: 1 } },
										{ insert: 'Sign and number ' },
										{ insert: 'each print', attributes: { bold: true } },
										{ insert: '.' },
										{ insert: '\n', attributes: { list: 'bullet' } },
									],
								},
								{
									...body,
									orderedList: { paddingLeft: 16, gap: 7 },
									unorderedList: { paddingLeft: 16, gap: 7 },
								},
							),
						],
						{ flex: 1, alignItems: 'stretch' },
					),
					new Column(
						[
							label('03    /    IMAGE EMBEDS', {
								color: red,
								marginBottom: 12,
							}),
							new Delta(
								{
									ops: [
										{
											insert: { image: exampleImage('logo.png') },
											attributes: {
												width: 185,
												link: 'https://github.com/MoritzLoewenstein/pdf-lib',
											},
										},
										{ insert: '\n' },
										{
											insert: { image: exampleImage('fold.png') },
											attributes: { width: embedWidth, height: 'auto' },
										},
										{ insert: '\n' },
										{
											insert: 'THE FOLD    /    END OF DELTA',
											attributes: { bold: true },
										},
									],
								},
								{ ...body, fontSize: 11 },
							),
						],
						{
							width: embedWidth + 2 * padding,
							padding,
							backgroundColor: '#fff5eb',
							borderBottomRightRadius: 24,
						},
					),
				],
				{ width, gap: 30, alignItems: 'start' },
			),
			new Text(
				'Proof check: wrapped lines start under the first word, not the marker. The linked logo sits above the print, and the caption comes last.',
				{
					width,
					fontSize: 12,
					color: ink,
					marginTop: 22,
					paddingTop: 12,
					borderTop: `1pt solid ${red}`,
				},
			),
		);
	},
};
