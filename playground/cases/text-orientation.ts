import { Column, Row, Text } from '../../index.ts';
import { label, masthead, paperlab } from './paperlab.ts';
import type { PdfTestCase } from './types.ts';

const plum = '#501744';
const pink = '#ffc2d8';
const gold = '#ffcf59';

export const textOrientationCase: PdfTestCase = {
	name: 'text-orientation',
	description:
		'Bottom-to-top alignment, line spacing and wrapping in rotated labels.',
	build(renderer) {
		const width = paperlab(renderer, 'TYPE     /     SIDEWAYS-LR', plum);
		const anchors = ['left', 'center', 'right'] as const;
		renderer.addNodes([
			masthead(
				width,
				'Text orientation',
				'Turn a line of type 90° and see how its anchors move.',
				plum,
				pink,
				'Aa',
			),
			new Row(
				anchors.map(
					(textAlign, i) =>
						new Column(
							[
								label('BOTTOM TO TOP', {
									writingMode: 'sideways-lr',
									textAlign,
									fontSize: 19,
									height: 200,
									padding: 14,
									color: plum,
									backgroundColor: [pink, gold, '#e4d7ff'][i],
									borderTopRightRadius: 38,
								}),
								label(
									`${textAlign}    /    ${['bottom', 'middle', 'top'][i]}`,
									{
										fontSize: 14,
										textAlign: 'center',
										marginTop: 6,
									},
								),
							],
							{ flex: 1, alignItems: 'stretch' },
						),
				),
				{ width, gap: 12, marginBottom: 22 },
			),
			new Row(
				[
					label('LINE A\nLINE B\nLINE C', {
						flex: 1,
						height: 100,
						writingMode: 'sideways-lr',
						textAlign: 'left',
						fontSize: 16,
						padding: 12,
						color: pink,
						backgroundColor: plum,
					}),
					new Column(
						[
							label('Three lines, one anchor', {
								fontSize: 19,
								marginBottom: 6,
							}),
							new Text(
								'Read A, B and C from left to right. The three lines start at the same bottom edge, with equal space between them.',
								{ fontSize: 13, color: plum },
							),
						],
						{ flex: 2, alignItems: 'stretch' },
					),
				],
				{ width, gap: 24, alignItems: 'flex-start', marginBottom: 20 },
			),
			new Row(
				[140, 220].map(
					(height) =>
						new Row(
							[
								label('A GUIDE TO PRINTED PAGE SIZES', {
									width: 40,
									height,
									paddingLeft: 4,
									paddingRight: 4,
									paddingTop: 6,
									paddingBottom: 12,
									fontSize: 9,
									textAlign: 'center',
									writingMode: 'sideways-lr',
									backgroundColor: gold,
									color: plum,
									border: '1pt solid #501744',
								}),
								new Column(
									[
										label(`40 × ${height} pt`, {
											fontSize: 18,
											color: plum,
											marginBottom: 6,
										}),
										new Text(
											height === 140
												? 'The shorter spine wraps onto two lines. Both stay inside the gold strip.'
												: 'The taller spine fits the same words on one centered line.',
											{ fontSize: 13, color: plum },
										),
									],
									{ flex: 1, alignItems: 'stretch', paddingTop: 8 },
								),
							],
							{ flex: 1, gap: 16, alignItems: 'flex-start' },
						),
				),
				{ width, gap: 14, alignItems: 'flex-start' },
			),
		]);
	},
};
