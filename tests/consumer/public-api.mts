import {
	Cell,
	type CellDefaults,
	type CellSettings,
	Column,
	Delta,
	type DocumentMetadata,
	Grid,
	H1,
	type HeadingSettings,
	type ListItem,
	Node,
	OrderedList,
	Page,
	type PageMargins,
	Paragraph,
	type ParagraphStyle,
	Ref,
	Row,
	Table,
	TableOfContents,
	Text,
	UnorderedList,
} from '@moritzloewenstein/pdf-lib';
import { Renderer as JsPDF } from '@moritzloewenstein/pdf-lib/jspdf';
import { Renderer as Typst } from '@moritzloewenstein/pdf-lib/typst';
import {
	createTypstRenderer,
	deltaToTypst,
} from '@moritzloewenstein/pdf-lib/typst-util';

const heading: HeadingSettings = {
	width: 'fit-content',
	language: 'en-GB',
	color: [1, 2, 3] as const,
};
const title: H1 = new H1('Title', heading);
const defaults: DocumentMetadata & PageMargins & CellDefaults = {
	language: 'de-AT',
	margin: '1cm',
	gridCell: { padding: 2 },
};
new Typst(defaults);
new Typst({ pdfStandard: 'ua-1', title: 'Report', language: 'en' });
// @ts-expect-error Typst supports PDF/UA-1 only.
new Typst({ pdfStandard: 'ua-2' });
// @ts-expect-error jsPDF does not export tagged PDFs.
new JsPDF({ pdfStandard: 'ua-1' });
const ops = [{ insert: 'Hello' }] as const;
const style: ParagraphStyle = { marginTop: '2mm', marginBottom: 6 };
const richTextOptions = { paragraph: style };
new Typst(richTextOptions);
new JsPDF(richTextOptions);
deltaToTypst(new Delta({ ops }, richTextOptions).operations, richTextOptions);
new Typst().setFooter(new Text([Ref.page(), ' / ', Ref.pages()]));
new Text(Ref.titleLink('#intro'), { fontWeight: 'bold', width: '100%' });
new Text([Ref.title('#intro'), ' ', Ref.page('#intro', { minDigits: 3 })]);
new Text([
	Ref.titleLink('#intro'),
	' ',
	Ref.pageLink('#intro', { minDigits: 3 }),
]);
// @ts-expect-error A page link requires a destination.
Ref.pageLink();
// @ts-expect-error Title links require a fragment.
Ref.titleLink('intro');
// @ts-expect-error References require a fragment.
Ref.page('intro');
// @ts-expect-error Use pageLink to opt into linking.
Ref.page('#intro', { link: false });
new JsPDF().setHeader(
	new Paragraph([{ text: Ref.page({ minDigits: 1 }), fontWeight: 'bold' }]),
);
// @ts-expect-error Page fields are not Delta embeds.
new Delta([{ insert: Ref.page() }]);
// @ts-expect-error Omit minDigits for automatic padding.
Ref.page({ minDigits: 'auto' });
const paragraph = new Paragraph('Hello');
// @ts-expect-error Parsed layout data is internal.
paragraph.blocks;
// @ts-expect-error Named CSS colors are not supported.
new Text('Invalid', { color: 'red' });
new Row({ padding: [4, '1mm'], borderRadius: '0 2pt 4px 0', gap: [0, 4] });
new Column({ padding: '2pt 0', borderRadius: [4, 0, '5pt', 2], gap: '2pt' });
// @ts-expect-error A column only has a vertical gap.
new Column({ gap: '0 2pt' });
// @ts-expect-error A dedicated page only has a vertical gap.
new Page({ gap: [1, 2] });
new Page({ rowGap: 0 });
new Column({ rowGap: '2pt' });
new Row({ gap: 4, rowGap: 0 });
// @ts-expect-error A column has only one gap axis.
new Column({ gap: 4, rowGap: 0 });
// @ts-expect-error A page has only one gap axis.
new Page([], { gap: 0, rowGap: 4 });
// @ts-expect-error A dedicated page always ends the sheet.
new Page({ breakAfter: 'avoid' });
// @ts-expect-error A uniform radius takes a scalar, not a one-element array.
new Node({ borderRadius: ['4pt'] });
// @ts-expect-error Three-sided shorthand is not supported.
new Node({ padding: '1pt 2pt 3pt' });
// @ts-expect-error Three corners are not supported.
new Node({ borderRadius: [1, 2, 3] });
// @ts-expect-error Gap has only two axes.
new Row({ gap: [1, 2, 3, 4] });
new JsPDF({ margin: [1, 2] });
new Delta([], { image: { margin: '1pt 2pt 0 4pt' } });
// @ts-expect-error Three-value margins are not supported.
new JsPDF({ margin: [1, 2, 3] });
const items: readonly ListItem[] = [
	'Print',
	new UnorderedList([[{ text: 'Draft', fontWeight: 'bold' }]]),
];
new OrderedList([paragraph.content, ...items], { gap: 3, paddingLeft: '2mm' })
	.items;
// @ts-expect-error Only renderer and Delta defaults distinguish the two list types.
new OrderedList(items, { orderedList: { gap: 1 } });
// @ts-expect-error Only rich text and lists can be list entries.
new OrderedList([new Text('Not a run')]);
const text = new Text('Body', { width: 'fit-content' });
const settings: CellSettings = { colSpan: 2, padding: '2mm' };
const cells = [new Cell('Name'), new Cell('Value'), new Cell(text, settings)];
const grid = new Grid(cells, { gridTemplateColumns: ['1fr', '1fr'] });
const table = new Table(cells, {
	gridTemplateColumns: ['1fr', '1fr'],
	headerRows: 1,
});
new TableOfContents({ depth: 2, rowGap: 4 });
new TableOfContents(
	({ entries }) =>
		new Grid(
			entries.map(({ title }) => new Cell(title)),
			{ gridTemplateColumns: ['1fr'], rowGap: 4 },
		),
);
const entries = [{ title: 'Intro', href: '#intro' }] as const;
new TableOfContents(entries, { rowGap: 4 });
new TableOfContents(entries, ({ entries }) => (entries.length ? grid : null));
// @ts-expect-error Custom factories filter entries themselves.
new TableOfContents(() => grid, { depth: 2 });
// @ts-expect-error Manual entries already specify which levels to include.
new TableOfContents(entries, { depth: 2 });
// @ts-expect-error Manual entries are the first argument.
new TableOfContents({ entries });
// @ts-expect-error Contents use a layout grid, not a data table.
new TableOfContents(() => table);
const page = new Page({
	size: 'a4',
	gap: 12,
	alignItems: 'end',
	justifyContent: 'start',
}).add(title, text);
const bytes = new Uint8Array(0);
for (const renderer of [
	new JsPDF({ lineHeight: 1.5 }),
	new Typst({ lineHeight: 1.5 }),
]) {
	await renderer.addFont(bytes);
	renderer.add(page, new Text('Next', { lineHeight: 1.8 }));
	const measurement = await renderer.measure(text);
	// @ts-expect-error Wrapped lines are not a portable measurement.
	measurement.lines;
}
createTypstRenderer({ fonts: [bytes] });

// @ts-expect-error Fixed-level headings cannot override their level.
new H1('Title', { headingLevel: 3 });
// @ts-expect-error Pages cannot be flex children.
new Page({ flex: 1 });
// @ts-expect-error The renderer owns the top page margin.
new Page({ marginTop: 12 });
// @ts-expect-error The renderer owns the bottom page margin.
new Page([text], { marginBottom: 8 });
// @ts-expect-error Alignment uses start and end on both axes.
new Row({ alignItems: 'flex-end' });
// @ts-expect-error An empty box has no intrinsic content.
new Node({ width: 'fit-content' });
new Column({ width: 'fit-content' });
new Row({ width: 'fit-content' });
new Row({ width: 'auto', maxWidth: '85%', flexBasis: '25%' });
// @ts-expect-error Percentage heights require a definite containing block.
new Column({ height: '75%' });
// @ts-expect-error A dedicated page cannot shrink to fit its children.
new Page({ width: 'fit-content' });
// @ts-expect-error A dedicated page cannot fragment.
new Page({ breakInside: 'auto' });
// @ts-expect-error Node renderers use addFont().
new Typst({ fonts: [bytes] });
