import { Column, H1, Node, Page, Row, Text } from '@moritzloewenstein/pdf-lib';
import { Renderer as JsPDF } from '@moritzloewenstein/pdf-lib/jspdf';
import { Renderer as Typst } from '@moritzloewenstein/pdf-lib/typst';
import { createTypstRenderer } from '@moritzloewenstein/pdf-lib/typst-util';

const title = new H1('Title', { width: 'fit-content' });
const text = new Text('Body', { width: 'fit-content' });
const page = new Page([title, text], { size: 'a4' });
const bytes = new Uint8Array(0);
for (const renderer of [new JsPDF(), new Typst()]) {
	await renderer.addFont(bytes);
	await renderer.measure(page);
}
createTypstRenderer({ fonts: [bytes] });

// @ts-expect-error Only text nodes support intrinsic sizing.
new Node({ width: 'fit-content' });
// @ts-expect-error Columns need a numeric or unit width.
new Column({ width: 'fit-content' });
// @ts-expect-error Rows need a numeric or unit width.
new Row({ width: 'fit-content' });
// @ts-expect-error A dedicated page cannot shrink to fit its children.
new Page({ width: 'fit-content' });
// @ts-expect-error A dedicated page cannot fragment.
new Page({ breakInside: 'auto' });
// @ts-expect-error Node renderers use addFont().
new Typst({ fonts: [bytes] });
