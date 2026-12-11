import { fileURLToPath } from 'node:url';
import type { PdfTestCase, PdfTestEngine } from './types.ts';

const midnight = '#181530';
const slate = '#494563';
const violet = '#5126a7';
const lilac = '#eae1ff';
const jade = '#006357';
const mint = '#d4f8e6';
const peach = '#ffe2d4';
const yellow = '#ffdd74';
const white = '#ffffff';
const logo = fileURLToPath(new URL('../../images/logo.png', import.meta.url));

export const testEverythingCase: PdfTestCase = {
	name: 'test-everything',
	description:
		'A three-page night-sky festival zine: CSS-style boxes, Grid and Table, and typography with rich text and media.',
	build(engine, renderer) {
		const {
			Column,
			Delta,
			Grid,
			GridCell,
			Image,
			PageBreak,
			Row,
			Table,
			TableCell,
			Text,
		} = engine;
		const width = Math.floor(renderer.contentWidth);
		const gap = 14;
		const half = (width - gap) / 2;
		const text = (
			content: string,
			settings?: ConstructorParameters<typeof Text>[2],
		) =>
			new Text(renderer, content, {
				width,
				fontSize: 12,
				color: midnight,
				...settings,
			});
		const label = (
			content: string,
			settings?: ConstructorParameters<typeof Text>[2],
		) =>
			text(content, {
				fontSize: 10,
				fontWeight: 'bold',
				color: violet,
				...settings,
			});
		const section = (title: string) =>
			text(title, {
				headingLevel: 2,
				fontSize: 22,
				marginTop: 24,
				marginBottom: 7,
			});
		const description = (content: string) =>
			text(content, { color: slate, marginBottom: 12 });
		const add = (node: InstanceType<PdfTestEngine['Node']>) =>
			renderer.addNode(node);

		renderer.setHeader(
			new Row(renderer, { width, alignItems: 'flex-start' })
				.addNode(label('ORBIT AFTER DARK', { width: half, color: midnight }))
				.addNode(
					label('PDF-LIB  /  LAYOUT LAB', { width: half, textAlign: 'right' }),
				),
			{ marginBottom: 15 },
		);
		renderer.setFooter(
			({ pageNumber, totalPages }) =>
				new Row(renderer, {
					width,
					alignItems: 'flex-start',
					paddingTop: 9,
					borderTop: '1pt solid #d8d0e7',
				})
					.addNode(
						label('ORBIT FIELD GUIDE  /  MÜNCHEN, 2030', {
							width: 330,
							color: slate,
						}),
					)
					.addNode(
						label(`Page ${pageNumber} of ${totalPages}`, {
							width: 100,
							textAlign: 'right',
						}),
					),
			{ marginTop: 12 },
		);

		const hero = (
			chapter: string,
			title: string,
			subtitle: string,
			color: string,
			badge: string,
			badgeColor: string,
		) =>
			new Row(renderer, {
				width,
				minHeight: 180,
				alignItems: 'flex-start',
				padding: 22,
				backgroundColor: color,
				borderTopLeftRadius: 26,
				borderBottomRightRadius: 38,
			})
				.addNode(
					new Column(renderer, { width: width - 143 })
						.addNode(
							label(chapter, {
								width: width - 143,
								color: badgeColor,
								marginBottom: 8,
							}),
						)
						.addNode(
							text(title, {
								width: width - 143,
								headingLevel: 1,
								fontSize: 43,
								color: white,
								marginTop: 0,
								marginBottom: 6,
							}),
						)
						.addNode(
							text(subtitle, {
								width: width - 143,
								color: white,
								fontSize: 13,
							}),
						),
				)
				.addNode(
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

		// 01 / Box model and wrapping rows.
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
			new Row(renderer, { width, columnGap: gap, alignItems: 'flex-start' })
				.addNode(
					new Column(renderer, {
						width: half,
						height: 160,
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
						.addNode(label('A  /  FOUR SIDES', { width: 208, marginBottom: 8 }))
						.addNode(
							text('Prism pass', {
								width: 208,
								fontSize: 23,
								fontWeight: 'bold',
								marginBottom: 8,
							}),
						)
						.addNode(
							text(
								'Top 4 pt   /   Right 1 pt\nBottom 3 pt   /   Left 9 pt\nWatch the colors meet around the curves.',
								{ width: 208 },
							),
						),
				)
				.addNode(
					new Column(renderer, {
						width: half,
						height: 160,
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
						.addNode(
							label('B  /  ONE MISSING EDGE', {
								width: 208,
								color: '#9a3c37',
								marginBottom: 8,
							}),
						)
						.addNode(
							text('Sunset pass', {
								width: 208,
								fontSize: 23,
								fontWeight: 'bold',
								marginBottom: 8,
							}),
						)
						.addNode(
							text(
								'Start with an outline. Unset the top, then make the bottom heavier. The fill keeps its shape.',
								{ width: 208 },
							),
						),
				),
		);

		add(section('Let the row wrap'));
		add(
			description(
				'Three equal cards fit on the first line. The fourth wraps back to the left.',
			),
		);
		const cardWidth = (width - 2 * gap) / 3;
		const stops = new Row(renderer, {
			width,
			flexWrap: 'wrap',
			justifyContent: 'flex-start',
			columnGap: gap,
			alignItems: 'flex-start',
		});
		for (const [stop, fill] of [
			['01  Moon deck', lilac],
			['02  Meteor bar', mint],
			['03  Night market', yellow],
			['04  Dawn walk', peach],
		]) {
			stops.addNode(
				new Column(renderer, { width: cardWidth, paddingBottom: 7 }).addNode(
					text(stop, {
						width: cardWidth,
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
		add(stops);
		add(
			label(
				'BOX-SIZING: BORDER-BOX  /  PADDING AND BORDERS FIT INSIDE THE SET WIDTH',
				{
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
		add(new PageBreak(renderer));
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
			new Column(renderer, {
				width,
				padding: 12,
				backgroundColor: mint,
				borderRadius: 18,
				breakInside: 'avoid',
			}).addNode(
				new Grid(
					renderer,
					[
						new GridCell(
							[
								{
									text: 'NIGHT MARKET  /  SITE MAP',
									fontWeight: 'bold',
									color: jade,
								},
							],
							{ colSpan: 3, paddingLeft: 16 },
						),
						new GridCell([
							{ text: 'A  /  Entry', fontWeight: 'bold', color: jade },
						]),
						new GridCell([
							{
								text: 'B  /  Telescope lawn',
								fontWeight: 'bold',
								color: violet,
							},
						]),
						new GridCell('C  /  Lookout'),
						new GridCell(
							[
								{
									text: 'D  /  Warm drinks and red-light gear',
									fontStyle: 'italic',
								},
							],
							{ colSpan: 2 },
						),
						new GridCell('  '),
					],
					{
						gridTemplateColumns: [108, '2fr', '1fr'],
						gridTemplateRows: [38, 64, 'auto'],
						columnGap: 8,
						rowGap: 8,
						cellBorderWidth: 0.8,
						cell: { padding: 8, paddingLeft: 10 },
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
			new Column(renderer, {
				width,
				padding: 12,
				backgroundColor: lilac,
				borderRadius: 18,
				breakInside: 'avoid',
			}).addNode(
				new Table(
					renderer,
					[
						...['Time', 'Event', 'Meet at'].map(
							(heading) =>
								new TableCell([
									{ text: heading, fontWeight: 'bold', color: violet },
								]),
						),
						new TableCell('20:30'),
						new TableCell('Blue-hour photo walk'),
						new TableCell('Entry'),
						new TableCell('22:15'),
						new TableCell(
							'Find Saturn through a telescope and sketch the rings before they drift out of view.',
						),
						new TableCell('Telescope lawn'),
						new TableCell('05:10'),
						new TableCell('First light and hot chocolate'),
						new TableCell('Lookout'),
					],
					{
						headerRows: 1,
						gridTemplateColumns: [70, '2fr', '1fr'],
						cellBorderWidth: 0.6,
						cell: { padding: 10, paddingTop: 8, paddingBottom: 8 },
						alignItems: 'center',
					},
				),
			),
		);

		// 03 / Text alignment, intrinsic media sizing and rich-text flow.
		add(new PageBreak(renderer));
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
		const fieldWidth = width - 62 - gap;
		add(
			new Row(renderer, { width, columnGap: gap, alignItems: 'flex-start' })
				.addNode(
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
				.addNode(
					new Column(renderer, {
						width: fieldWidth,
						height: 114,
						padding: 13,
						backgroundColor: peach,
						borderTopRightRadius: 15,
						borderBottomRightRadius: 15,
					})
						.addNode(
							label('FIELD KIT  /  INTRINSIC IMAGE SIZING', {
								width: fieldWidth - 26,
								marginBottom: 5,
							}),
						)
						.addNode(
							text(
								'Two upward lines. One logo scaled to fit 140 × 19 pt without stretching.',
								{ width: fieldWidth - 26, marginBottom: 7 },
							),
						)
						.addNode(
							new Image(renderer, logo, {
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
				renderer,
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
					orderedList: { marginLeft: 15, gap: 3 },
					unorderedList: { gap: 2 },
				},
			),
		);

		add(section('Choose a reading rhythm'));
		const comparison = new Row(renderer, {
			width,
			columnGap: gap,
			alignItems: 'flex-start',
		});
		for (const [caption, textAlign] of [
			['RAGGED RIGHT', 'left'],
			['JUSTIFIED', 'justify'],
		] as const) {
			comparison.addNode(
				new Column(renderer, {
					width: half,
					padding: 13,
					backgroundColor: lilac,
					borderRadius: 14,
				})
					.addNode(label(caption, { width: half - 26, marginBottom: 6 }))
					.addNode(
						text(
							'At the edge of the lawn, the city lights fade. Give your eyes a minute and the faint stars will start to show up, one by one, over the trees.',
							{ width: half - 26, textAlign },
						),
					),
			);
		}
		add(comparison);
	},
};
