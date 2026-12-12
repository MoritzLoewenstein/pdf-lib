import { Column, Image, PageBreak, Row, Text } from '../../index.ts';
import { exampleImage } from './example-image.ts';
import { label, masthead, paperlab } from './paperlab.ts';
import type { PdfTestCase } from './types.ts';

const navy = '#152753';
const sky = '#c5e8fc';
const archive = [
	['Photography', 120, 'TIFF', 'Contact sheets complete.', '#205ac0'],
	['Illustrations', 45, 'SVG', 'Outlined type checked.', '#df543c'],
	['Documents', 30, 'PDF', 'Searchable text verified.', '#04766d'],
	[
		'Sketches',
		20,
		'PNG',
		'Only approved sketches appear in the catalogue. Keep the early drafts in the archive for the next edition.',
		'#8050aa',
	],
	['Templates', 15, 'INDD', 'Fonts packaged.', '#ad6211'],
	['Attachments', 10, 'ZIP', 'Backup verified.', '#5d6b87'],
] as const;

export const paginatedReportCase: PdfTestCase = {
	name: 'paginated-report',
	description:
		'A manual page break between a summary and inventory, with running headers, paired previews and a wrapping row.',
	build(renderer, context) {
		const width = paperlab(renderer, 'REPORT     /     MEDIA ARCHIVE', navy);
		const total = archive.reduce((sum, [, count]) => sum + count, 0);
		const largest = Math.max(...archive.map(([, count]) => count));
		const date = (context?.nowIso ?? new Date().toISOString()).slice(0, 10);
		renderer.addNodes([
			masthead(
				width,
				'Report with a page break',
				'A collection summary followed by a separate inventory.',
				navy,
				sky,
				'01',
			),
			new Row(
				[
					new Column(
						[
							label('MEDIA ARCHIVE     /     COLLECTION SIZE', { color: navy }),
							label(String(total), { fontSize: 84, color: navy }),
							label('FILES IN SIX CATEGORIES', { color: navy }),
						],
						{
							flex: 1,
							backgroundColor: sky,
							padding: 21,
							borderBottomLeftRadius: 42,
						},
					),
					new Image(exampleImage('fold.png'), { width: 190, height: 'auto' }),
				],
				{ width, gap: 15, alignItems: 'stretch', marginBottom: 20 },
			),
			label('Collection breakdown', {
				fontSize: 23,
				color: navy,
				marginBottom: 12,
			}),
			...archive.map(
				([name, count, , , color]) =>
					new Row(
						[
							label(name, { width: 110, fontSize: 13 }),
							new Column(
								[
									new Column({
										width: ((width - 170) * count) / largest,
										height: 13,
										backgroundColor: color,
										borderTopRightRadius: 8,
									}),
								],
								{ width: width - 170, backgroundColor: '#eef2fc' },
							),
							label(String(count), {
								width: 40,
								textAlign: 'right',
								fontSize: 13,
							}),
						],
						{ width, alignItems: 'flex-start', marginBottom: 10 },
					),
			),
			label('PAGE BREAK     /     INVENTORY FOLLOWS', {
				color: navy,
				marginTop: 16,
				paddingTop: 12,
				borderTop: `1pt solid ${navy}`,
				width,
			}),
			new Text(
				'The inventory starts on a new sheet even though there is room here. Look for the same running header and a new page number.',
				{ width, fontSize: 13, color: navy, marginTop: 5 },
			),
			new PageBreak(),
			masthead(
				width,
				'Media inventory',
				`Editorial archive     /     ${date}     /     ${total} files`,
				navy,
				sky,
				'02',
			),
			new Row(
				[
					new Column(
						[
							new Image(exampleImage('fold.png'), {
								width: 126,
								height: 'auto',
							}),
						],
						{
							flex: 1,
							padding: 12,
							alignItems: 'center',
							justifyContent: 'center',
							backgroundColor: '#f2f4fd',
						},
					),
					new Column(
						[
							new Image(exampleImage('logo.png'), {
								width: 208,
								height: 'auto',
							}),
						],
						{
							flex: 1,
							padding: 12,
							alignItems: 'center',
							justifyContent: 'center',
							backgroundColor: sky,
						},
					),
				],
				{ width, gap: 14, alignItems: 'stretch' },
			),
			new Row(
				[
					label('FIG. 01    /    SQUARE PRINT'),
					label('FIG. 02    /    WIDE WORDMARK'),
				],
				{ width, marginTop: 7, marginBottom: 24 },
			),
			...[['Category', 'Files', 'Format', 'Archive notes'], ...archive].map(
				(row, i) =>
					new Row(
						row.slice(0, 4).map(
							(cell, j) =>
								new Text(String(cell), {
									...(j === 3 ? { flex: 1 } : { width: [123, 55, 80][j] }),
									padding: 9,
									fontSize: 12,
									fontWeight: i === 0 || j === 0 ? 'bold' : 'normal',
									color: i === 0 ? '#ffffff' : navy,
									backgroundColor: i === 0 ? navy : i % 2 ? '#f2f4fd' : sky,
								}),
						),
						{ width, alignItems: 'stretch' },
					),
			),
			new Text(
				'Compare the two preview frames: their bottom edges should align. In the Sketches row, all four cells grow to match the longer note.',
				{ width, color: navy, fontSize: 13, marginTop: 18 },
			),
		]);
	},
};
