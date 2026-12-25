import {
	Cell,
	Column,
	Grid,
	H1,
	H2,
	H3,
	Link,
	PageBreak,
	Paragraph,
	Ref,
	type RichText,
	Row,
	TableOfContents,
	Text,
	type TextContent,
} from '../../index.ts';
import { exampleFont } from './example-font.ts';
import type { PdfTestCase } from './types.ts';

const ink = '#321d36';
const berry = '#a22d51';
const blush = '#f9e4e6';
const serif = {
	fontFamily: 'DejaVu Serif',
	fontWeight: 'bold',
	color: ink,
} as const;
const sans = { fontFamily: 'Source Sans 3', color: ink } as const;
const label = (text: TextContent) =>
	new Text(text, {
		...sans,
		fontSize: 11,
		fontWeight: 'bold',
		color: berry,
	});
const body = (text: RichText) =>
	new Paragraph(text, {
		...sans,
		fontSize: 14,
		lineHeight: 1.4,
	});
const chapter = (title: string) =>
	new H2(title, {
		...serif,
		fontSize: 36,
		marginTop: 8,
		marginBottom: 14,
	});
const section = (title: string) =>
	new H3(title, {
		...serif,
		fontSize: 19,
		marginTop: 22,
		marginBottom: 5,
	});

export const typographyCase: PdfTestCase = {
	name: 'typography',
	description:
		'Reading Type: serif headings, rich text and a linked table of contents.',
	async build(renderer) {
		const isJsPDF = 'doc' in renderer;
		await renderer.addFont(exampleFont('DejaVuSerif-Bold.ttf'));
		const footer = (first: boolean) =>
			new Row(
				[
					first
						? label('READING TYPE')
						: new Link('BACK TO CONTENTS', {
								...sans,
								href: '#contents',
								color: berry,
								fontSize: 11,
								fontWeight: 'bold',
							}),
					label([Ref.page(), '   /   ', Ref.pages()]),
				],
				{ borderTop: `1pt solid ${ink}`, paddingTop: 8 },
			);
		if (isJsPDF)
			renderer.setFooter(({ pageNumber }) => footer(pageNumber === 1));
		else renderer.setFooter(footer(false));

		renderer.add(
			new Row(
				[
					new H1('Reading\nType', {
						...serif,
						id: null,
						fontSize: 48,
						color: '#fff8ee',
						marginTop: 0,
						marginBottom: 0,
					}),
					new Text('Aa', { ...serif, fontSize: 148, color: '#ffabb9' }),
				],
				{ backgroundColor: ink, padding: 26, alignItems: 'center' },
			),
			new Column(
				[
					label('A FIELD GUIDE TO TYPOGRAPHY     /     NO. 01'),
					new Paragraph(
						[
							{ text: 'Pick up a book. ', fontWeight: 'bold' },
							{
								text: 'Before you read a single word, notice where your eye lands. Turn a page and watch what changes. Follow the journey from ',
							},
							{ text: 'one letter', fontStyle: 'italic' },
							{ text: ' to a whole page.' },
						],
						{ ...sans, fontSize: 17, lineHeight: 1.35, marginTop: 12 },
					),
					new H2('Contents', {
						...serif,
						id: null,
						fontSize: 26,
						marginTop: 28,
						marginBottom: 10,
					}),
					!isJsPDF
						? new TableOfContents({ id: 'contents' })
						: new TableOfContents(
								({ entries }) =>
									new Grid(
										entries.flatMap(({ href, title, level }) => {
											const major = level === 2;
											const style = major
												? { ...serif, fontSize: 17, paddingTop: 10 }
												: { ...sans, fontSize: 14 };
											return [
												new Cell(
													new Link(title, {
														...style,
														href,
														paddingLeft: major ? 0 : 20,
													}),
												),
												new Cell(
													new Text(Ref.pageLink(href, { minDigits: 1 }), {
														...style,
														color: berry,
														width: '100%',
														textAlign: 'right',
													}),
												),
											];
										}),
										{
											id: 'contents',
											gridTemplateColumns: ['1fr', 42],
											cell: { padding: 0, borderWidth: 0 },
											rowGap: 8,
										},
									),
							),
				],
				{ padding: 28 },
			),
			new PageBreak(),
			new Column(
				[
					label('01     /     LETTERFORMS'),
					chapter('Look at a letter'),
					body([
						{ text: 'Start with the lowercase ' },
						{ text: 'g', fontWeight: 'bold', color: berry },
						{
							text: '. Draw one from memory, then compare it with the two below. How many loops did you draw? Where did you put the little ear?',
						},
					]),
					new Row(
						[serif, sans].map(
							(face) =>
								new Column(
									[
										new Text('g', {
											...face,
											fontSize: 92,
											height: 132,
											alignContent: 'center',
										}),
										label(face.fontFamily),
									],
									{
										flex: 1,
										alignItems: 'center',
										backgroundColor: blush,
										padding: 14,
									},
								),
						),
						{ gap: 8, marginTop: 20 },
					),
					section('The ends of strokes'),
					body([
						{ text: 'A serif ', fontWeight: 'bold' },
						{
							text: 'is a small finishing stroke. Look at the feet of the capital A on the cover. Now find the A in BACK TO CONTENTS below. Its strokes stop cleanly. We call this style ',
						},
						{ text: 'sans serif.', fontStyle: 'italic' },
					]),
					section('The space inside'),
					body([
						{ text: 'The white space enclosed by a letter is its ' },
						{ text: 'counter', fontStyle: 'italic', color: berry },
						{
							text: '. Trace the white shape inside each g above. One has a second enclosed space below the line. Can you find another letter with two counters?',
						},
					]),
					section('A change of voice'),
					body([
						{ text: 'Read these aloud: ' },
						{ text: 'I', fontStyle: 'italic' },
						{ text: ' said the door was open. I said the ' },
						{ text: 'door', fontStyle: 'italic' },
						{
							text: ' was open. The words stay put, but the emphasis moves. Use ',
						},
						{ text: 'bold', fontWeight: 'bold' },
						{
							text: ' when the reader needs to find a word before reading the sentence.',
						},
					]),
				],
				{ padding: 28 },
			),
			new PageBreak(),
			new Column(
				[
					label('02     /     COMPOSITION'),
					chapter('Listen to the page'),
					body(
						'Hold a printed page at arm’s length and squint. The words dissolve into bands of grey. A heading makes a dark patch. A paragraph break lets light in. You can see the rhythm before you can read the story.',
					),
					section('The length of a line'),
					body([
						{ text: 'Printers call the width of a line its ' },
						{ text: 'measure', fontStyle: 'italic' },
						{
							text: '. On a very long line the eye can lose its place on the way back. On a short one it has to turn too often. Try the same sentence at two widths.',
						},
					]),
					new Column(
						[200, 390].map(
							(width) =>
								new Paragraph(
									'In the quiet of the reading room, someone turned a page.',
									{ ...sans, width, fontSize: 15, lineHeight: 1.35 },
								),
						),
						{
							padding: 20,
							gap: 16,
							marginTop: 16,
							backgroundColor: blush,
							borderLeft: `3pt solid ${berry}`,
						},
					),
					section('Room between lines'),
					body([
						{ text: 'Leading', fontWeight: 'bold' },
						{
							text: ' takes its name from the strips of lead that printers slipped between rows of metal type. As a column gets wider, a little extra space between lines can help your eye find the next one.',
						},
					]),
					section('A final proof'),
					body([
						{
							text: 'Print a page at actual size. Mark every place where you ',
						},
						{ text: 'stumble', textDecorationLine: 'line-through' },
						{ text: ' pause', color: berry, fontWeight: 'bold' },
						{
							text: '. Change just one setting, then read it again. For a closer look at the shapes themselves, return to ',
						},
						{
							text: 'The space inside',
							href: '#the-space-inside',
							color: berry,
							textDecorationLine: 'underline',
						},
						{ text: '.' },
					]),
				],
				{ padding: 28 },
			),
		);
	},
};
