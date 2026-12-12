import {
	Cell,
	type CellSettings,
	Column,
	Grid,
	H1,
	type ListItem,
	Node,
	OrderedList,
	Page,
	Row,
	Table,
	Text,
	UnorderedList,
} from '@moritzloewenstein/pdf-lib';
import { Renderer as JsPDF } from '@moritzloewenstein/pdf-lib/jspdf';
import { Renderer as Typst } from '@moritzloewenstein/pdf-lib/typst';
import { createTypstRenderer } from '@moritzloewenstein/pdf-lib/typst-util';

const title = new H1('Title', { width: 'fit-content' });
const items: readonly ListItem[] = [
	'Print',
	new UnorderedList([[{ text: 'Draft', fontWeight: 'bold' }]]),
];
new OrderedList(items);
// @ts-expect-error Only rich text and lists can be list entries.
new OrderedList([new Text('Not a run')]);
const text = new Text('Body', { width: 'fit-content' });
const settings: CellSettings = { colSpan: 2, padding: '2mm' };
const cells = [new Cell('Name'), new Cell('Value'), new Cell(text, settings)];
new Grid(cells, { gridTemplateColumns: ['1fr', '1fr'] });
new Table(cells, { gridTemplateColumns: ['1fr', '1fr'], headerRows: 1 });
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
