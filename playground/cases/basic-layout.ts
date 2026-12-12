import { Column, Row, Text } from '../../index.ts';
import type { PdfTestCase } from './types.ts';

const longParagraph = Array.from({ length: 70 }, (_, index) => {
	const number = String(index + 1).padStart(2, '0');
	return `${number}  ${index === 0 ? 'START' : index === 69 ? 'END' : 'Continue in sequence'}`;
}).join('\n');

export const basicLayoutCase: PdfTestCase = {
	name: 'basic-layout',
	description: 'Header, row layout, and multi-page splittable text.',
	build(renderer, context) {
		const renderedAt = context?.nowIso ?? new Date().toISOString();

		const headerRow = new Row({
			width: 525,
			paddingLeft: 8,
			paddingRight: 8,
			paddingTop: 6,
			paddingBottom: 6,
			justifyContent: 'space-between',
			border: '1pt solid #d0d0d0',
			backgroundColor: '#fafafa',
			alignItems: 'flex-start',
		});

		headerRow
			.addNode(
				new Text('BASIC LAYOUT / REPEATING HEADER', {
					width: 250,
					fontSize: 10,
					fontWeight: 'bold',
				}),
			)
			.addNode(
				new Text(renderedAt, {
					width: 240,
					fontSize: 10,
					textAlign: 'right',
				}),
			);
		const card = new Column({
			breakInside: 'auto',
			width: 525,
			paddingLeft: 12,
			paddingRight: 12,
			paddingTop: 12,
			paddingBottom: 12,
			marginBottom: 12,
			backgroundColor: '#f4f4f4',
			border: '1pt solid #1a1a1a',
		});

		card.addNode(
			new Text('Basic layout: alignment and page flow', {
				width: 499,
				fontSize: 24,
				fontWeight: 'bold',
				marginBottom: 8,
			}),
		);
		card.addNode(
			new Text(
				'1. Row: blue cards share a top edge and sit against opposite sides of the gray frame. Only the narrow card wraps.',
				{
					width: 499,
					fontSize: 11,
					marginBottom: 6,
				},
			),
		);

		const metadataRow = new Row({
			width: 499,
			paddingLeft: 8,
			paddingRight: 8,
			paddingTop: 6,
			paddingBottom: 6,
			marginBottom: 10,
			justifyContent: 'space-between',
			border: '1pt solid #cccccc',
			alignItems: 'flex-start',
		});

		metadataRow
			.addNode(
				new Text('Same words, different line breaks.', {
					width: 118,
					fontSize: 11,
					paddingLeft: 6,
					paddingRight: 6,
					paddingTop: 4,
					paddingBottom: 4,
					backgroundColor: '#ddeafa',
				}),
			)
			.addNode(
				new Text('Same words, different line breaks.', {
					width: 230,
					fontSize: 11,
					paddingLeft: 6,
					paddingRight: 6,
					paddingTop: 4,
					paddingBottom: 4,
					backgroundColor: '#ddeafa',
					textAlign: 'right',
				}),
			);

		card.addNode(metadataRow);
		card.addNode(
			new Text(
				'2. Follow 01 through 70 without gaps or repeats. The split may differ; each page repeats the header and numbers its footer.',
				{
					width: 499,
					fontSize: 11,
					marginBottom: 6,
				},
			),
		);
		card.addNode(
			new Text(longParagraph, {
				width: 499,
				fontSize: 11,
				paddingLeft: 6,
				paddingRight: 6,
				paddingTop: 6,
				paddingBottom: 6,
				border: '1pt solid #9a9a9a',
			}),
		);

		renderer.addNode(card);
		renderer.setHeader(headerRow, { marginBottom: 8 });
		renderer.setFooter(
			({ pageNumber, totalPages }) => {
				const footerRow = new Row({
					width: 525,
					paddingLeft: 8,
					paddingRight: 8,
					paddingTop: 6,
					paddingBottom: 6,
					justifyContent: 'space-between',
					border: '1pt solid #cccccc',
					backgroundColor: '#f8f8f8',
					alignItems: 'flex-start',
				});

				footerRow
					.addNode(
						new Text('BASIC LAYOUT / REPEATING FOOTER', {
							width: 250,
							fontSize: 10,
						}),
					)
					.addNode(
						new Text(`Page ${pageNumber} of ${totalPages}`, {
							width: 240,
							fontSize: 10,
							textAlign: 'right',
						}),
					);
				return footerRow;
			},
			{ marginTop: 8 },
		);
	},
};
