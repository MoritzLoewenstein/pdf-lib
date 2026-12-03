import type { PdfTestCase, PdfTestEngine, Renderer } from './types.ts';

const CONTENT_WIDTH = 525;
const CARD_WIDTH = 160;

function createOrientationCard(
	{ Column, Text }: PdfTestEngine,
	renderer: Renderer,
	title: string,
	textAlign: 'left' | 'center' | 'right',
) {
	const card = new Column(renderer, {
		width: CARD_WIDTH,
		paddingLeft: 8,
		paddingRight: 8,
		paddingTop: 8,
		paddingBottom: 8,
		border: { width: 1, color: '#c8c8c8' },
		backgroundColor: '#f8f8f8',
	});

	card.addNode(
		new Text(renderer, title, {
			width: CARD_WIDTH - 16,
			fontSize: 9,
			fontWeight: 'bold',
			textAlign: 'center',
			marginBottom: 6,
		}),
	);

	card.addNode(
		new Text(renderer, 'BOTTOM TO TOP', {
			width: CARD_WIDTH - 16,
			minHeight: renderer.toPDFUnit(120),
			fixedHeight: renderer.toPDFUnit(120),
			paddingLeft: 8,
			paddingRight: 8,
			paddingTop: 8,
			paddingBottom: 12,
			border: { width: 1, color: '#9a9a9a' },
			backgroundColor: '#ffffff',
			fontSize: 10,
			textAlign,
			textOrientation: 'bottom-to-top',
		}),
	);

	return card;
}

export const textOrientationCase: PdfTestCase = {
	name: 'text-orientation',
	description:
		'Bottom-to-top text rendering with alignment and multi-line spacing checks.',
	build(engine, renderer) {
		const { Column, Row, Text } = engine;
		const content = new Column(renderer, {
			width: CONTENT_WIDTH,
			paddingLeft: 12,
			paddingRight: 12,
			paddingTop: 12,
			paddingBottom: 12,
			backgroundColor: '#fafafa',
			border: { width: 1, color: '#d8d8d8' },
		});

		content.addNode(
			new Text(renderer, 'Bottom-to-top text: anchors and wrapping', {
				width: 501,
				fontSize: 16,
				fontWeight: 'bold',
				marginBottom: 10,
			}),
		);

		content.addNode(
			new Text(
				renderer,
				'1. Compare the three anchors: the same label should move from bottom to middle to top.',
				{
					width: 501,
					fontSize: 10,
					marginBottom: 6,
				},
			),
		);

		const alignmentRow = new Row(renderer, {
			width: 501,
			justify: 'space-between',
			fillHeight: false,
			marginBottom: 12,
		});

		alignmentRow
			.addNode(createOrientationCard(engine, renderer, 'align: left', 'left'))
			.addNode(
				createOrientationCard(engine, renderer, 'align: center', 'center'),
			)
			.addNode(
				createOrientationCard(engine, renderer, 'align: right', 'right'),
			);

		content.addNode(alignmentRow);

		content.addNode(
			new Text(
				renderer,
				'2. A, B, C should read from left to right as three evenly spaced lines with a common bottom anchor.',
				{
					width: 501,
					fontSize: 10,
					marginBottom: 4,
				},
			),
		);

		content.addNode(
			new Text(renderer, 'LINE A\nLINE B\nLINE C', {
				width: 501,
				minHeight: renderer.toPDFUnit(120),
				fixedHeight: renderer.toPDFUnit(120),
				paddingLeft: 10,
				paddingRight: 10,
				paddingTop: 10,
				paddingBottom: 12,
				border: { width: 1, color: '#9a9a9a' },
				backgroundColor: '#ffffff',
				fontSize: 10,
				textAlign: 'left',
				textOrientation: 'bottom-to-top',
				marginBottom: 10,
			}),
		);

		content.addNode(
			new Text(
				renderer,
				'3. Both labels are 40 pt wide. Only the 140 pt box should wrap; the 220 pt control fits one line.',
				{
					width: 501,
					fontSize: 10,
					marginBottom: 4,
				},
			),
		);

		const wrapping = new Row(renderer, { width: 501, fillHeight: false });
		for (const [height, note] of [
			[
				140,
				'140 pt: split into two lines. All letters must stay inside the yellow box.',
			],
			[220, '220 pt: same text, still centered, but on one line.'],
		] as const) {
			wrapping.addNode(
				new Row(renderer, {
					width: 242,
					justify: 'flex-start',
					columnGap: 8,
					fillHeight: false,
				})
					.addNode(
						new Text(renderer, 'UBERSICHT UBER DIE KLIMARISIKEN', {
							width: 40,
							fixedHeight: renderer.toPDFUnit(height),
							paddingLeft: 4,
							paddingRight: 4,
							paddingTop: 6,
							paddingBottom: 12,
							fontSize: 9,
							fontWeight: 'bold',
							textAlign: 'center',
							textOrientation: 'bottom-to-top',
							border: { width: 1, color: '#9a9a9a' },
							backgroundColor: '#fef3c7',
						}),
					)
					.addNode(
						new Text(renderer, note, {
							width: 194,
							minHeight: renderer.toPDFUnit(height),
							fontSize: 10,
							paddingLeft: 8,
							paddingRight: 8,
							paddingTop: 8,
							paddingBottom: 8,
							backgroundColor: '#ffffff',
							border: { width: 1, color: '#9a9a9a' },
						}),
					),
			);
		}
		content.addNode(wrapping);

		renderer.addNode(content);
	},
};
