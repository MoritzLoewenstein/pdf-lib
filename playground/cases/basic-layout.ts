import { Column, Row, Text } from '../../index.ts';
import { label, masthead, paperlab } from './paperlab.ts';
import type { PdfTestCase } from './types.ts';

const ink = '#23382c';
const lime = '#d8fa87';
const workshops = [
	'Cut a stencil',
	'Mix a spot colour',
	'Set wooden type',
	'Carve a linocut',
	'Print a two-colour poster',
	'Fold a concertina',
	'Bind a notebook',
	'Make a slipcase',
	'Stamp the cover',
	'Hang the edition',
];
const days = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const programme = days
	.flatMap((day, d) =>
		workshops.map((title, i) => {
			const id = String(d * workshops.length + i + 1).padStart(2, '0');
			const time = String(9 + i).padStart(2, '0');
			return `${id}        /        ${day}       ${time}:00 – ${time}:45        +        Studio ${d + 1}        /        ${title}`;
		}),
	)
	.join('\n');

export const basicLayoutCase: PdfTestCase = {
	name: 'basic-layout',
	description:
		'Row alignment and a single block of text flowing across pages with running headers and footers.',
	build(renderer) {
		const width = paperlab(renderer, 'LAYOUT     /     OPEN STUDIO WEEK', ink);
		renderer.addNode(
			new Column(
				[
					masthead(
						width,
						'Rows and page flow',
						'Compare two widths, then follow one text block across pages.',
						ink,
						lime,
						'70',
					),
					label('01    /    TOP ALIGNMENT', { color: ink, marginBottom: 7 }),
					new Row(
						[118, 230].map((w) =>
							label('Same words, different line breaks.', {
								width: w,
								fontSize: 13,
								padding: 10,
								backgroundColor: lime,
								color: ink,
								textAlign: w === 118 ? 'left' : 'right',
							}),
						),
						{
							width,
							alignItems: 'flex-start',
							justifyContent: 'space-between',
							padding: 12,
							backgroundColor: '#edf2eb',
							marginBottom: 6,
						},
					),
					new Text(
						'Both cards sit against opposite sides of the row. Only the narrow card wraps.',
						{ fontSize: 12, color: ink, marginBottom: 18 },
					),
					label('02    /    THE WORKSHOP PROGRAMME', { color: ink }),
					new Text(
						'Follow sessions 01 to 70 without gaps or repeats. Check the header and page numbers on both sheets.',
						{ fontSize: 12, width, color: ink, marginTop: 4, marginBottom: 10 },
					),
					new Text(programme, {
						width,
						fontSize: 10,
						padding: 14,
						backgroundColor: '#eff6e5',
						borderLeft: '6pt solid #527844',
						color: ink,
					}),
				],
				{ width, breakInside: 'auto' },
			),
		);
	},
};
