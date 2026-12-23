import {
	Cell,
	type ColorInput,
	Column,
	Delta,
	Grid,
	Image,
	type Node,
	PageBreak,
	Row,
	Table,
	Text,
} from '../../index.ts';
import { exampleImage } from './example-image.ts';
import type { PdfTestCase } from './types.ts';

const midnight = '#181530';
const slate = '#494563';
const violet = '#5126a7';
const lilac = '#eae1ff';
const jade = '#006357';
const mint = '#d4f8e6';
const peach = '#ffe2d4';
const yellow = '#ffdd74';
const white = '#ffffff';
const logo = exampleImage('logo.png');

export const testEverythingCase: PdfTestCase = {
	name: 'test-everything',
	description:
		'A three-page night-sky festival zine: CSS-style boxes, Grid and Table, and typography with rich text and media.',
	build(renderer) {
		const width = Math.floor(renderer.contentWidth);
		const gap = 14;
		const text = (
			content: string,
			settings?: ConstructorParameters<typeof Text>[1],
		) =>
			new Text(content, {
				fontSize: 12,
				color: midnight,
				...settings,
			});
		const label = (
			content: string,
			settings?: ConstructorParameters<typeof Text>[1],
		) =>
			text(content, {
				fontSize: 10,
				fontWeight: 'bold',
				color: violet,
				...settings,
			});
		const section = (title: string) =>
			text(title, {
				width,
				headingLevel: 2,
				fontSize: 22,
				marginTop: 24,
				marginBottom: 7,
			});
		const description = (content: string) =>
			text(content, { width, color: slate, marginBottom: 12 });
		const add = (node: Node) => renderer.add(node);

		renderer.setHeader(
			new Row({ width, gap, alignItems: 'start' })
				.add(label('ORBIT AFTER DARK', { flex: 1, color: midnight }))
				.add(label('PDF-LIB  /  LAYOUT LAB', { flex: 1, textAlign: 'right' })),
			{ marginBottom: 15 },
		);
		renderer.setFooter(
			({ pageNumber, totalPages }) =>
				new Row({
					width,
					alignItems: 'start',
					paddingTop: 9,
					borderTop: '1pt solid #d8d0e7',
				})
					.add(
						label('ORBIT FIELD GUIDE  /  MÜNCHEN, 2030', {
							color: slate,
						}),
					)
					.add(
						label(`Page ${pageNumber} of ${totalPages}`, {
							textAlign: 'right',
						}),
					),
			{ marginTop: 12 },
		);

		const hero = (
			chapter: string,
			title: string,
			subtitle: string,
			color: ColorInput,
			badge: string,
			badgeColor: ColorInput,
		) =>
			new Row({
				width,
				minHeight: 180,
				gap: 19,
				alignItems: 'start',
				padding: 22,
				backgroundColor: color,
				borderTopLeftRadius: 26,
				borderBottomRightRadius: 38,
			})
				.add(
					new Column({ flex: 1, alignItems: 'stretch' })
						.add(
							label(chapter, {
								color: badgeColor,
								marginBottom: 8,
							}),
						)
						.add(
							text(title, {
								headingLevel: 1,
								fontSize: 43,
								color: white,
								marginTop: 0,
								marginBottom: 6,
							}),
						)
						.add(
							text(subtitle, {
								color: white,
								fontSize: 13,
							}),
						),
				)
				.add(
					text(badge, {
						width: 80,
						height: 80,
						fontSize: 34,
						fontWeight: 'bold',
						textAlign: 'center',
						alignContent: 'center',
						backgroundColor: badgeColor,
						borderRadius: 40,
					}),
				);

		// 01 / Box model and grid cards.
		add(
			hero(
				'01  /  THE BOX MODEL',
				'Orbit after dark',
				'A pocket festival guide for people who like their\nnight skies dark and their PDFs bright.',
				violet,
				'01',
				yellow,
			),
		);
		add(section('Dress the edges'));
		add(
			description(
				'Each side gets its own width and color. The corner radii are independent, too.',
			),
		);

		add(
			new Row({ columnGap: gap, minHeight: 160, breakInside: 'avoid' })
				.add(
					new Column({
						alignItems: 'stretch',
						padding: '16px',
						paddingLeft: 18,
						backgroundColor: lilac,
						borderTop: '4pt solid #5126a7',
						borderRight: '1pt solid #006357',
						borderBottom: '3pt solid #e65b4f',
						borderLeft: '9pt solid #9366ef',
						borderTopLeftRadius: 42,
						borderTopRightRadius: 12,
						borderBottomRightRadius: 32,
						borderBottomLeftRadius: 0,
					})
						.add(label('A  /  FOUR SIDES', { marginBottom: 8 }))
						.add(
							text('Prism pass', {
								fontSize: 23,
								fontWeight: 'bold',
								marginBottom: 8,
							}),
						)
						.add(
							text(
								'Top 4 pt   /   Right 1 pt\nBottom 3 pt   /   Left 9 pt\nWatch the colors meet around the curves.',
							),
						),
				)
				.add(
					new Column({
						alignItems: 'stretch',
						padding: 16,
						paddingTop: 20,
						backgroundColor: peach,
						border: '1pt solid #9a3c37',
						borderTop: 'none',
						borderBottom: '6pt solid #e65b4f',
						borderRadius: 24,
						borderTopRightRadius: 0,
						borderBottomRightRadius: 44,
					})
						.add(
							label('B  /  ONE MISSING EDGE', {
								color: '#9a3c37',
								marginBottom: 8,
							}),
						)
						.add(
							text('Sunset pass', {
								fontSize: 23,
								fontWeight: 'bold',
								marginBottom: 8,
							}),
						)
						.add(
							text(
								'Start with an outline. Unset the top, then make the bottom heavier. The fill keeps its shape.',
							),
						),
				),
		);

		add(section('Three tracks, four stops'));
		add(
			description(
				'Three equal grid tracks share the space. The fourth card starts a new row.',
			),
		);
		const stops: Cell[] = [];
		for (const [stop, fill] of [
			['01  Moon deck', lilac],
			['02  Meteor bar', mint],
			['03  Night market', yellow],
			['04  Dawn walk', peach],
		] as const) {
			stops.push(
				new Cell(
					text(stop, {
						width: '100%',
						height: 54,
						paddingLeft: 13,
						alignContent: 'center',
						fontWeight: 'bold',
						backgroundColor: fill,
						borderRadius: 12,
						borderBottomLeftRadius: 0,
					}),
				),
			);
		}
		add(
			new Grid([...stops, new Cell('', { colSpan: 2 })], {
				gridTemplateColumns: ['1fr', '1fr', '1fr'],
				columnGap: gap,
				rowGap: 7,
				marginBottom: 7,
				cell: { padding: 0, borderWidth: 0 },
			}),
		);
		add(
			label(
				'BOX-SIZING: BORDER-BOX  /  PADDING AND BORDERS FIT INSIDE THE SET WIDTH',
				{
					width,
					marginTop: 19,
					backgroundColor: midnight,
					color: white,
					padding: 12,
					borderRadius: 8,
				},
			),
		);

		// 02 / Grid for layout, Table for data. Their APIs style the tracks and cells;
		// the surrounding Column supplies the colored panel and rounded corners.
		add(new PageBreak());
		add(
			hero(
				'02  /  GRID + TABLE',
				'Plot the night',
				'Two ways to organize the same festival:\ntracks for layout, headers for data.',
				jade,
				'02',
				mint,
			),
		);
		add(section('Festival map'));
		add(
			description(
				'The title spans all tracks. Spot the wide middle track and the open corner.',
			),
		);
		add(
			new Column({
				width,
				padding: 12,
				backgroundColor: mint,
				borderRadius: 18,
				breakInside: 'avoid',
			}).add(
				new Grid(
					[
						new Cell(
							[
								{
									text: 'NIGHT MARKET  /  SITE MAP',
									fontWeight: 'bold',
									color: jade,
								},
							],
							{ colSpan: 3, paddingLeft: 16 },
						),
						new Cell([
							{ text: 'A  /  Entry', fontWeight: 'bold', color: jade },
						]),
						new Cell([
							{
								text: 'B  /  Telescope lawn',
								fontWeight: 'bold',
								color: violet,
							},
						]),
						new Cell('C  /  Lookout'),
						new Cell(
							[
								{
									text: 'D  /  Warm drinks and red-light gear',
									fontStyle: 'italic',
								},
							],
							{ colSpan: 2 },
						),
						new Cell('  '),
					],
					{
						gridTemplateColumns: [108, '2fr', '1fr'],
						gridTemplateRows: [38, 64, 'auto'],
						columnGap: 8,
						rowGap: 8,
						cell: { padding: 8, paddingLeft: 10, borderWidth: 0.8 },
						alignItems: 'center',
						emptyCells: 'hide',
					},
				),
			),
		);

		add(section('Launch timetable'));
		add(
			description(
				'A real header row labels the data. The middle event wraps without splitting its row.',
			),
		);
		add(
			new Column({
				width,
				padding: 12,
				backgroundColor: lilac,
				borderRadius: 18,
				breakInside: 'avoid',
			}).add(
				new Table(
					[
						...['Time', 'Event', 'Meet at'].map(
							(heading) =>
								new Cell([
									{ text: heading, fontWeight: 'bold', color: violet },
								]),
						),
						new Cell('20:30'),
						new Cell('Blue-hour photo walk'),
						new Cell('Entry'),
						new Cell('22:15'),
						new Cell(
							'Find Saturn through a telescope and sketch the rings before they drift out of view.',
						),
						new Cell('Telescope lawn'),
						new Cell('05:10'),
						new Cell('First light and hot chocolate'),
						new Cell('Lookout'),
					],
					{
						headerRows: 1,
						gridTemplateColumns: [70, '2fr', '1fr'],
						cell: {
							padding: 10,
							paddingTop: 8,
							paddingBottom: 8,
							borderWidth: 0.6,
						},
						alignItems: 'center',
					},
				),
			),
		);

		// 03 / Text alignment, intrinsic media sizing and rich-text flow.
		add(new PageBreak());
		add(
			hero(
				'03  /  TYPE + MEDIA',
				'Tune the signal',
				'Give the words room to breathe. Then turn\na few of them on their side.',
				midnight,
				'03',
				peach,
			),
		);
		add(section('Turn it sideways'));
		add(
			new Row({ columnGap: gap, breakInside: 'avoid' })
				.add(
					text('LATE NIGHT FIELD NOTES', {
						width: 62,
						height: 114,
						padding: 8,
						paddingBottom: 13,
						writingMode: 'sideways-lr',
						textAlign: 'center',
						alignContent: 'center',
						fontSize: 11,
						fontWeight: 'bold',
						backgroundColor: violet,
						color: white,
						borderTopLeftRadius: 15,
						borderBottomLeftRadius: 15,
					}),
				)
				.add(
					new Column({
						flex: 1,
						alignItems: 'stretch',
						padding: 13,
						backgroundColor: peach,
						borderTopRightRadius: 15,
						borderBottomRightRadius: 15,
					})
						.add(
							label('FIELD KIT  /  INTRINSIC IMAGE SIZING', {
								marginBottom: 5,
							}),
						)
						.add(
							text(
								'Two upward lines. One logo scaled to fit 140 × 19 pt without stretching.',
								{ marginBottom: 7 },
							),
						)
						.add(
							new Image(logo, {
								alignSelf: 'start',
								width: 'auto',
								height: 'auto',
								maxWidth: 140,
								maxHeight: 19,
								alt: 'Paper Lab logo',
							}),
						),
				),
		);

		add(section('Mix runs and lists'));
		add(
			new Delta(
				[
					{ insert: 'Pack light. ', attributes: { bold: true } },
					{
						insert: 'Leave room for the unexpected.\n',
						attributes: { italic: true },
					},
					{
						insert: 'Bring a red flashlight.\n',
						attributes: { list: 'ordered' },
					},
					{
						insert: 'Cover bright LEDs with red film.\n',
						attributes: { list: 'bullet', indent: 1 },
					},
					{
						insert: 'Let your eyes adjust to the dark.\n',
						attributes: { list: 'ordered' },
					},
					{ insert: 'Read the ' },
					{
						insert: 'PDF layout source',
						attributes: {
							link: 'https://github.com/MoritzLoewenstein/pdf-lib',
							underline: true,
						},
					},
					{ insert: ' for more.\n' },
				],
				{
					width,
					padding: 14,
					backgroundColor: mint,
					borderRadius: 14,
					fontSize: 12,
					lineHeight: 1.35,
					orderedList: { paddingLeft: 15, gap: 3 },
					unorderedList: { gap: 2 },
				},
			),
		);

		add(section('Choose a reading rhythm'));
		const comparison = new Row({
			width,
			columnGap: gap,
			alignItems: 'start',
		});
		for (const [caption, textAlign] of [
			['RAGGED RIGHT', 'left'],
			['JUSTIFIED', 'justify'],
		] as const) {
			comparison.add(
				new Column({
					flex: 1,
					alignItems: 'stretch',
					padding: 13,
					backgroundColor: lilac,
					borderRadius: 14,
				})
					.add(label(caption, { marginBottom: 6 }))
					.add(
						text(
							'At the edge of the lawn, the city lights fade. Give your eyes a minute and the faint stars will start to show up, one by one, over the trees.',
							{ textAlign },
						),
					),
			);
		}
		add(comparison);
	},
};
