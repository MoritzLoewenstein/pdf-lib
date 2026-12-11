# pdf-lib

[Documentation and playground](https://moritzloewenstein.github.io/pdf-lib/)

Use the Node and pnpm versions pinned in `package.json` (`engines.node` and
`devEngines.packageManager`). CI and `.agents/setup` read those pins; run
`.agents/setup` to install the pinned toolchain and locked dependencies in an orb.
In browsers, jsPDF custom font loading requires native `Uint8Array.prototype.toBase64()` support.

To build the docs locally, [build the Typst compiler](#rebuild-the-bundled-engines), then run `pnpm run docs:build`. Deploy `docs/site/dist` with the GitHub Actions Pages source. For local previews, serve the output with CORS enabled (`Access-Control-Allow-Origin: *`), as GitHub Pages does, so the isolated playground can load its renderer bundles.

The docs intentionally use matching Parcel 3 prereleases for Markdown and JS
transformers. The `typescript-docs` alias stays on TypeScript 6, the last release
line with the JavaScript compiler API used by the API reference generator;
the primary TypeScript dependency uses the current compiler independently.

The package has three entry points. The existing root import is an alias for `/jspdf`.

| Entry point                             | API                                                                                |
| --------------------------------------- | ---------------------------------------------------------------------------------- |
| `@moritzloewenstein/pdf-lib/jspdf`      | `Renderer` and document layout nodes, backed by jsPDF and Yoga. No Typst compiler. |
| `@moritzloewenstein/pdf-lib/typst`      | The node-building API, backed by generated Typst source. Does not import jsPDF.    |
| `@moritzloewenstein/pdf-lib/typst-util` | Convert Quill Delta to `.typ`, or compile `.typ` directly without the node API.    |

For `/jspdf` (or the root import), install its optional peers. Typst-only consumers do not need them.

```sh
npm install jspdf@^4.2.1 @depup/pdf-lib__standard-fonts@1.0.0-depup.0
```

The standard-font metrics fork uses pako 2, matching jsPDF's PNG decoder.
No dependency override is needed to share one pako version.

SVG sizing uses the native `DOMParser` in browsers. In Node, it loads
`@xmldom/xmldom` on demand when SVG dimensions are requested. Text-only rendering
does not load the XML parser.

The package ships its own Typst compiler. Both Typst entry points work without installing compiler peers, and Delta-to-source conversion does not load WASM.

Both node renderers accept `title`, `author`, and `language` as PDF metadata options. Use a language or locale code such as `'de'`, `'de-DE'`, or `'en-GB'`. Typst also uses the language for native shaping and hyphenation. jsPDF selects a hyphenation dictionary for text wrapping from the document language, even when its metadata writer does not recognize the code.

## Build PDFs with Typst nodes

```ts
import {
	Column,
	Delta,
	Renderer,
	Text,
} from '@moritzloewenstein/pdf-lib/typst';

const renderer = new Renderer({
	language: 'de',
	marginLeft: 32,
	marginRight: 32,
});
renderer.addNode(
	new Column(renderer, {
		width: renderer.contentWidth,
		breakInside: 'auto',
	}).addNodes([
		new Text(renderer, 'Monatsbericht', {
			fontSize: 22,
			breakAfter: 'avoid',
		}),
		new Delta(
			renderer,
			{ ops: [{ insert: 'Übersicht über die wichtigsten Änderungen.\n' }] },
			{
				textAlign: 'justify',
			},
		),
	]),
);
renderer.setFooter(
	({ pageNumber, totalPages }) =>
		new Text(renderer, `Seite ${pageNumber} von ${totalPages}`),
);
const { pdf, diagnostics } = await renderer.toArrayBuffer();
if (pdf === null) console.error(diagnostics.errors);
```

In a browser, pass `wasmUrl` to `new Renderer({ wasmUrl, ... })` as shown for the utility below. Typst owns text shaping, wrapping, hyphenation and page flow. Choose `language: 'de'` for German. Custom fonts use their embedded family names and can be loaded through `fonts` or `registerFont`.

This is not a pixel-identical drop-in replacement: `renderer.doc` supports page dimensions and `setLineHeightFactor`, not arbitrary jsPDF methods. Synchronous text metrics are estimates, and `Node.split()` does not expose Typst's generated fragments. For body-node customizations, override `toTypst()` rather than drawing through `render(x, y)`; the coordinate hook runs for headers and footers only. If a footer factory varies text length enough to need extra lines, reserve its full height with `setFooter(factory, { height })`.

## Layout and render diagnostics

Both node renderers return `{ pdf, diagnostics }` from `toArrayBuffer()` and `{ diagnostics }` from `save(name, debug?)`. Diagnostics contain `errors` and `warnings` arrays with a `code`, `message`, and, for tree validation, a `path`. A layout or rendering error returns `pdf: null`; `save()` does not write or open a PDF in that case. Warnings alone do not prevent output. For example, an omitted zero-height body node reports `empty-body-node`. Input rejected while constructing a node (such as a negative margin) still throws at construction time.

`Row`, `Column`, and horizontal `Text` default to `breakInside: 'auto'`. `'auto'` allows fragmentation at supported boundaries; it does not make an indivisible child breakable. Set `'avoid'` to move the whole box intact to a fresh page if it does not fit the remaining space. Headings default to `'avoid'`; fixed-height boxes and rotated text remain intact. `Row`'s `flexWrap` is separate: it wraps cells horizontally, regardless of the page fragmentation policy. `Paragraph`, `Delta`, lists, and tables retain their own automatic pagination rules.

`maxWidth` caps a node's box width in points and defaults to `renderer.contentWidth` for the active page. Text wraps within the resulting width, images and SVGs scale proportionally, and table column widths scale together. An explicit cap replaces the default, but the layout still rejects boxes that overflow their parent's inner width or the page body. It does not distribute free space or shrink the children of a row to make them fit.

Rendering rejects these layouts:

- A box wider than the body or its parent's inner width, or a row line whose tracks and gaps exceed the row's inner width. A single oversized cell still fails with `flexWrap: 'wrap'`. Width limits use the page size, insets and ancestor padding.
- An indivisible box or fragment too tall for a **fresh** page body after insets, header/footer reservations and ancestor padding, or content that needs more than its box's fixed height. A table row must fit together with its repeated header.
- A layout cycle, a node placed in more than one location, or a node created for a different renderer. An indivisible parent suppresses automatic fragmentation of its descendants regardless of node type; nesting `auto` inside `avoid` is valid if the content fits.
- Invalid geometry, including nonfinite dimensions, padding wider than its box, or insets and decoration reservations that leave no room for body content.
- A `PageBreak` with no path to the document flow (see below).
- A `Page` nested inside another node or used as a page decoration.

These are layout-box checks, not an ink-bounds audit of every glyph, stroke, or custom painter. The engines still differ in shaping, available breakpoints and pagination; this does not add CSS fragmentation rules or widow/orphan control. [The layout review](docs/layout_review.md) describes the original limitations and tradeoffs.

## Build content without Quill

The same document API is available from `/jspdf` and `/typst`:

```ts
import {
	H2,
	ListItem,
	OrderedList,
	Paragraph,
	Renderer,
	Table,
	TableCell,
} from '@moritzloewenstein/pdf-lib/typst';

const renderer = new Renderer({ orderedList: { gap: 4 } });
const content = [
	new H2(renderer, 'Report'),
	new Paragraph(
		renderer,
		[
			{ text: 'Read the ' },
			{ text: 'full report', bold: true, link: 'https://example.org/report' },
		],
		{ fontSize: 12 },
	),
	new OrderedList(renderer, [
		new ListItem('Findings'),
		new ListItem('Next steps'),
	]),
	new Table(
		renderer,
		[
			new TableCell('Region'),
			new TableCell('Total'),
			new TableCell('North'),
			new TableCell('42'),
		],
		{ headerRows: 1, gridTemplateColumns: [180, 80] },
	),
];
for (const node of content) renderer.addNode(node);
```

`Paragraph`, list items and table cells accept plain text or runs styled with `bold`, `italic`, `color`, `underline`, `strikethrough` and `link`. Font size and line height apply to the whole paragraph, not individual runs. `UnorderedList` works like `OrderedList`; pass nested lists as the second `ListItem` argument, for example `[{ type: 'unordered', items: [new ListItem('Detail')] }]`. Use `new Heading(renderer, 2, 'Title')` or `H1` through `H6` for plain-text headings.

Set `orderedList: { marginLeft, gap }` and `unorderedList: { marginLeft, gap }` on the renderer, a list node, or `Delta`. `marginLeft` is the inset before the list's markers, measured from the containing flow or the parent item's text edge for nested lists. Quill's `attributes.indent` still controls nesting depth. `gap` adds space between sibling items. Node options override renderer defaults field by field. Without an override, top-level lists have no extra inset and nested lists retain a small default inset. Ordered markers grow to the left so their distance to the text stays constant and wrapped lines align with the item text.

`Table` and `Grid` take flat lists of `TableCell` and `GridCell`, respectively. `gridTemplateColumns` defines the column count and widths. Supply complete rows in left-to-right order; use an empty cell if needed. Columns accept fixed lengths or positive `fr` weights totaling at least `1fr`. Set `width` or `maxWidth` to cap the available width; fixed tracks do not shrink to fit. Optional `gridTemplateRows` takes one fixed length or `'auto'` per row and defaults to all auto. Use `columnGap`, `rowGap`, and `cellBorderWidth` (zero for no border) to style either node.

Use `marginTop` and `marginBottom` to add space outside a `Table` or `Grid`. Adjacent vertical margins in the same flow take the larger value rather than adding together. Margins default to zero and are omitted at page breaks; they do not repeat on continuation pages.

Set `alignItems` to `'start'` (default), `'center'`, or `'end'` to align content vertically within each cell. To merge adjacent columns, use `new TableCell('Regional totals', { colSpan: 2 })` or the same option on `GridCell`. A span includes the column gaps it crosses. Count a spanning cell once in the list, but count all its occupied columns when filling the row. A span cannot cross into the next row.

Use `padding` or `paddingTop`, `paddingRight`, `paddingBottom`, and `paddingLeft` on `Grid` and `Table` for space around the tracks. This space counts against the width budget and applies to every page fragment. For padding **inside** cells, use the same properties under `Renderer({ gridCell: { … }, tableCell: { … } })`, under `Grid` or `Table`'s `cell: { … }`, or directly on a cell. Replace `cellPadding` with `cell: { padding: … }`. On each side, a cell option takes precedence over a Grid or Table default, then a renderer default, then 4 pt. Within any one options object, the side-specific value wins over `padding`; use `0` to override a default.

Cells use border-box sizing: fixed tracks include padding and borders, and an auto row grows to fit its tallest cell including both. A full-span empty auto row is its top and bottom padding plus twice `cellBorderWidth`; `rowGap` is separate. Set `emptyCells: 'hide'` to omit borders on empty cells, including cells containing only ordinary whitespace. The default is `'show'`. Hiding a cell does not change its size, span, or position; a neighboring cell can still paint a shared edge.

Use `Table` for data and `Grid` for layout. Only Table accepts `headerRows` and repeats those rows on continuation pages. Typst emits native PDF table tags for Table, not Grid; jsPDF is untagged for both. Cells wrap at the engine's normal line breaks. If the content, padding, and borders cannot fit within the available cell width or a fixed row height, both engines return an overflow diagnostic instead of a PDF, including in page headers and footers. Empty cells add no text height. Rows stay intact: if a row cannot fit on a fresh page together with any repeated header, split the content into multiple rows.

`headerRows` also marks semantic column headers in Typst, even on a single page; no separate `TableHeader` class is needed. Accessible first-column (row) headers are not currently supported. See the [table API and accessibility review](docs/table_review.md) for Typst's experimental alternative, pagination verification, and unsupported cases.

## Explicit page breaks

Both `/jspdf` (and the root import) and `/typst` export `PageBreak` and `PageBreakSettings`:

```ts
renderer.addNode(new Text(renderer, 'First page'));
renderer.addNode(new PageBreak(renderer));
renderer.addNode(new Text(renderer, 'Next page'));
```

`new PageBreak(renderer, { skipIfEmpty: true })` is the default, equivalent to Typst's `pagebreak(weak: true)`: leading and trailing breaks do not add blank pages, and consecutive weak breaks collapse. Set `skipIfEmpty: false` to preserve empty pages, including a leading or trailing blank page. Two consecutive strong breaks leave one blank page between content. Weak breaks adjacent to a strong break collapse into that strong break. Breaks discard sibling margins at the page boundary and do not count as zero-height body nodes or emit skipped-node warnings. Headers and footers still appear on intentional blank body pages.

In both engines, place `PageBreak` directly in document flow or inside a chain of variable-height Columns with `breakInside: 'auto'`. Each column is split around the break, retaining its styling and padding. A break is not valid inside a Row, an indivisible Column, a `Page` or other explicit `addPage` content, or a page decoration. Place it between those containers instead. Table cells accept text/runs, not layout nodes.

## Put content on exactly one page

Set `size` on `Renderer` to choose the paper for ordinary flow. Both engines default to `'a4'`. Supported paper names are `a3`, `a4`, `a5`, `b4`, `b5`, `jis-b4`, `jis-b5`, `letter`, `legal`, and `ledger`. Combine a name with `landscape` or `portrait` in either order, or use either orientation keyword alone for A4.

For custom paper, use `size: '100mm 150mm'` or `size: ['100mm', '150mm']` in width–height order. Tuple members may mix absolute units and bare numbers in PDF points. A single absolute length (or point number) makes a square. Each dimension must be positive and at most 14,400 pt.

Add a top-level `Page` for a dedicated sheet. It defaults to `'a4'` independently of the renderer, and its box defaults to the available body width on that sheet. `breakInside` cannot split its content; if it cannot fit between the insets and decorations, rendering returns `pdf: null` with an error diagnostic. Flow added after a `Page` resumes on a new sheet using the renderer's size.

```ts
renderer.addNode(
	new Page(renderer, { size: 'a4 landscape' }).addNode(
		new Text(renderer, 'Landscape appendix'),
	),
);
```

Use `addPage(() => node, { size })` when you need to compute widths with `renderer.contentWidth` while the explicit page's size is active. If you omit `size` from `addPage`, it inherits the renderer's size.

## Length units

Bare numbers are PDF points (1 pt = 1/72 inch) in both renderers and in `deltaToTypst()`. Length options accept `pt`, `px`, `mm`, `cm`, `in`, `pc`, and `q`, for example `{ width: '2in', minHeight: '24mm', paddingLeft: '16px' }`. An explicit CSS pixel equals 0.75 pt. Relative values such as `%`, `em`, and `calc()` are not supported. `lineHeight` is a unitless font-size multiplier.

## Page margins and decoration spacing

Both renderers default to `marginTop`, `marginRight`, `marginBottom`, and `marginLeft` of 36 pt each. The header, body and footer start at the same left margin. `renderer.contentWidth` accounts for both horizontal margins and the active page width. Use `0` on any edge for edge-to-edge placement there.

`setHeader(node, { marginBottom: 12 })` and `setFooter(node, { marginTop: 12 })` reserve space between the node and the body without moving the decoration itself. Each defaults to 12 points when the decoration is present; use `0` to remove the gap. For space inside a node's background or border, use a single length in `padding` or set `paddingLeft`, `paddingRight`, `paddingTop`, and `paddingBottom` independently. A side-specific value overrides the shorthand. With neither set, a side defaults to `0`.

Omit `height` to have the renderer measure the header or footer content. A footer factory in automatically paginated flow uses a sample for that reservation; if the footer can grow on later pages, pass an explicit `height` that accommodates the largest result. A decoration that exceeds its reserved height produces `vertical-overflow` rather than overlapping the body.

## Space columns in a row

Set `columnGap` (default `0`) for the minimum horizontal gap between adjacent children of a `Row`. With `justifyContent: 'flex-start'` this is the actual gap. With `justifyContent: 'space-between'` (default) extra space is distributed between the children without reducing the minimum gap. `flexWrap: 'wrap'` counts the gap when deciding whether to start a new line. With the default `flexWrap: 'nowrap'`, rendering reports horizontal overflow if the children and gaps do not fit.

## Draw node borders

Use `border`, `borderTop`, `borderRight`, `borderBottom`, or `borderLeft` with `'<length> solid <hex color>'` (for example, `'1.5pt solid #555'`) or `'unset'`. The width can use any supported absolute unit. Shorthands accept three-, six-, or eight-digit hex colors.

By default, a border is invisible: `borderWidth` defaults to `1`, `borderColor` to black, and `borderStyle` is unset. Set `borderStyle: 'solid'` to draw a black outline with the default width. A width of `0` draws nothing.

`borderRadius` sets the default radius for all four corners of the border and background (even without a visible border). It defaults to `0`. Set `borderTopLeftRadius`, `borderTopRightRadius`, `borderBottomRightRadius`, or `borderBottomLeftRadius` to override one corner; use `0` to keep it square. Each option takes one nonnegative absolute length, such as `8` or `'12px'`. Large radii are limited by the box size. The radius does not change layout or clip the node's content. If the node spans pages, each fragment is rounded separately.

At rounded corners, a wider border takes more of the curve. If the neighboring border is missing, the visible border continues around the corner and tapers to zero. This also applies to page fragments and boxes that expand with `fillLastPage`.

The global `border` shorthand is applied first, then `borderWidth`, `borderColor`, and `borderStyle`, and finally each side shorthand, regardless of property order. For example, `{ border: '1pt solid #555', borderTop: 'unset', borderBottom: '2pt solid #000' }` removes the top edge and changes the bottom edge. `{ borderBottom: '1pt solid #555' }` draws only the bottom edge.

The box order is content → padding → border → margin. Like CSS `box-sizing: border-box`, an explicit `width` or `height` includes both padding and border, but not margins. For example, a width of `100`, padding of `8` on both sides, and a `2pt` border on both sides leave `80` pt for content. Auto-sized boxes include the border in their measurements, including when deciding what fits on a page.

## Align text inside a box

In both backends, `Text` accepts `verticalAlign` independently of `textAlign`. For example, `{ height: 46, textAlign: 'center', verticalAlign: 'middle' }` centers horizontal text on both axes. Omit `height` to size to content.

Node text styles use `fontFamily` and `color`. Rich-text nodes also accept a unitless `lineHeight` factor (e.g. `1.5`). `deltaToTypst()` uses the same text-style option names.

With `textAlign: 'justify'`, jsPDF uses `fast-justify` for horizontal `Text` with a numeric or omitted width and for ordinary rich-text paragraphs, including `Delta`. An omitted width fills the parent's inner width, or the page body for top-level nodes, limited by `maxWidth`; the text's padding and borders reduce the space available for lines. Explicit `Text` width `'fit-content'` keeps its shrink-to-content behavior. It measures styled text in the selected PDF fonts and preserves the computed lines and spacing across page breaks. Lists and headings keep their existing layout. Dictionaries load on demand for `ca`, `da`, `de`, `en`, `en-GB`, `es`, `fi`, `fr`, `gl`, `it`, `nl`, `pl`, `pt`, and `sv`; regional codes fall back to their language. Other languages still use paragraph optimization without dictionary hyphenation. Typst keeps its native text layout.

jsPDF's other text-wrapping paths also use those dictionaries: left/right/center-aligned `Text`, constrained `Text` width `'fit-content'`, and legacy rich-text wrapping, including left-aligned `Delta`, lists, and headings. These paths choose breaks greedily, measuring the hyphen in the selected font; non-justified lines keep natural spacing. Languages without a matching dictionary retain the previous wrapping behavior. Table cells retain their strict word-overflow checks.

Both `Delta` backends and `deltaToTypst()` ignore Quill operation attributes `font` and `size`, including attributes on terminating newlines. Set `fontFamily` and `fontSize` on the node or converter instead. Heading configuration, glyph fallback, bold, italic, colors, underline, strike, and links remain available.

| `verticalAlign` | Horizontal text | `textOrientation: 'bottom-to-top'` |
| --------------- | --------------- | ---------------------------------- |
| `'top'`         | Top (default)   | Left                               |
| `'middle'`      | Middle          | Center (default)                   |
| `'bottom'`      | Bottom          | Right                              |

Alignment uses the space inside the padding. Padding stays on the physical edges of the box; `textAlign` follows the reading direction, so `left`, `center`, and `right` place rotated text at the bottom, middle, and top respectively.

## Style headings in both backends

```ts
const renderer = new Renderer({
	fontSize: 14,
	headings: {
		2: { fontSize: 18, weight: 'bold', marginTop: 10, marginBottom: 5 },
	},
});
renderer.addNode(new H2(renderer, 'Geländedaten', { width: 320 }));
```

`Renderer({ fontSize })` sets the default size for text, paragraphs, lists, `Delta`, and table cells. It also sets the base for scaled headings. The default is 12 pt. `Renderer({ headings })` sets per-level defaults for both typed headings and Quill headings in `Delta`. A `Heading` or `H1`–`H6` can override `fontSize`, `fontWeight`, `marginTop`, or `marginBottom` individually. A `Delta` node can set its own base `fontSize` and override individual fields with its own `headings` map. `deltaToTypst()` has no renderer and takes its own `fontSize` and `headings` options.

In the page body, sibling nodes in the same vertical flow use the larger of the previous node's `marginBottom` and the next node's `marginTop`. Margins must be finite and nonnegative. There is no margin between nodes separated by a page break: the first node has no top margin and the last has no bottom margin. The same sibling rule applies inside a column; child margins do not become the column's outside margins. This does not change horizontal row gaps, padding, or header/footer spacing.

Zero-height body nodes do not participate in vertical flow, regardless of their margins. Each skipped node logs a warning once per render, and a skipped node can still request an explicit page break. Use a positive `minHeight` or vertical padding to reserve space intentionally. Empty Quill paragraphs at the start of a page are omitted; consecutive blank paragraphs between content on the same page keep their spacing.

`breakAfter: 'avoid'` asks the renderer to keep a node with the next one when possible. Unlike `breakInside`, it controls the boundary after the node, not breaks within it. Headings default to `breakAfter: 'avoid'`; use `breakAfter: 'auto'` (the default for other nodes) to opt out. Typst also writes a native PDF heading tag; jsPDF applies visual styling only and does not create a tagged PDF.

For a Typst `Image` node, pass `alt` to describe the image in the PDF structure without adding a visible caption:

```ts
renderer.addNode(
	new Image(renderer, logoUrl, {
		width: 64,
		height: 'auto',
		alt: 'Paper Lab logo',
	}),
);
```

## Render vector SVGs

Both `/jspdf` and `/typst` export `Svg` and `SvgSettings`:

```ts
import { Svg } from '@moritzloewenstein/pdf-lib/typst';

renderer.addNode(
	new Svg(
		renderer,
		'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 120"><path d="M0 0h240v120H0z" fill="#1261a0"/></svg>',
		{
			width: 240,
			height: 'auto',
			alt: 'Blue rectangle',
		},
	),
);
```

The source can be inline SVG XML, an HTTP(S), data or browser blob URL, or a local path / `file:` URL in Node. Browser URLs follow normal CORS rules. Sizing follows `Image`: default `100 × 100` viewport, numeric or `'auto'` dimensions, and `maxWidth` / `maxHeight` bounds that only shrink. Auto sizing uses SVG `width` / `height` (unitless/px, pt, pc, in, cm, mm, q) or `viewBox`; percentage-only SVGs without a viewBox need explicit numeric node dimensions. Intrinsic CSS-pixel sizes are treated as points, like raster image dimensions. Typst fits the artwork inside the viewport without stretching; jsPDF follows the SVG's `preserveAspectRatio` (normally centered, proportional fitting).

For jsPDF SVG output, additionally install `svg2pdf.js@^2.9.0`. It is loaded only when drawing an SVG. **jsPDF SVG rendering requires a full browser DOM**; plain Node and JSDOM are not supported by svg2pdf.js. Node callers receive an explicit error and can use Typst instead. Typst SVG output works in both Node and browsers without svg2pdf.js.

Both backends preserve vector artwork rather than rasterizing the entire SVG. The checked fixture preserves paths, gradients, clipping, transparency, and extractable SVG text. SVG support is not the entire browser SVG specification: filters, foreign content, scripts, external resources and custom fonts may behave differently or be unsupported. Embed assets and test your actual artwork; relative resources inside a standalone SVG are not resolved against its original URL by this API. For jsPDF custom/non-ASCII SVG text, register matching fonts before rendering.

Node-level `link` works in both backends. The checked SVG's internal `<a>` link survives in jsPDF but not Typst. Typst preserves `alt` as a tagged PDF Figure description; jsPDF is untagged and ignores it. SVG `<title>` / `<desc>` are not automatically promoted to PDF alternative text. Pass trusted SVG only: the jsPDF converter is not a sanitizer and can load referenced resources.

## Compile handwritten Typst

To insert trusted native content into the Typst node flow, subclass Typst's `Node` and return the snippet from `content()`. The inherited `toTypst()` keeps the normal box and its margins; for multi-page content, override `splittable` to return `true` and use a breakable parent. The node renderer still owns page flow and header/footer spacing. Use renderer settings for decoration gaps; use whole-document compilation below for raw page setup, native page breaks, or custom page decorations. Raw page commands inside a node can fail compilation or bypass the renderer's spacing guarantees.

In Node, pass the contents of a `.typ` file to `renderTypst`. Pass relative includes or assets in `files`; they are resolved relative to the virtual `/main.typ` and are available only for that call. The renderer does not resolve host files or remote packages. Compile errors reject with Typst diagnostics. Pass trusted source only.

```ts
import { readFile, writeFile } from 'node:fs/promises';
import { renderTypst } from '@moritzloewenstein/pdf-lib/typst-util';

const source = await readFile('report.typ', 'utf8');
const pdf = await renderTypst(source, {
	files: { 'logo.png': await readFile('logo.png') },
});
await writeFile('report.pdf', pdf);
```

In a Vite browser app, use the emitted WASM URL. Create and reuse the renderer on demand; the compiler is large and compilation runs on the calling thread. You can call it from a Web Worker to keep the UI responsive. Serve the WASM as `application/wasm`.

```ts
import { createTypstRenderer } from '@moritzloewenstein/pdf-lib/typst-util';
import wasmUrl from '@moritzloewenstein/pdf-lib/typst-compiler.wasm?url';

const renderTypst = await createTypstRenderer({ wasmUrl });
const pdf = await renderTypst('= Report\nHello from Typst.');
```

Both environments ship with **Source Sans 3** (Adobe, OFL 1.1) bundled at build time — no CDN required. The **Typst engine** uses the variable font (`SourceSans3[wght].ttf` + `SourceSans3-Italic[wght].ttf`), giving access to every weight from ExtraLight (200) through Black (900) in a single pair of files. The **jsPDF engine** uses four static TTF instances (Regular, Bold, Italic, Bold Italic) generated at wght=400 and wght=700, since jsPDF does not support variable font axes.

Choose the bundled coverage with `new Renderer({ fontPreset: 'latin-cyrillic' })` in either backend, or with `createTypstRenderer({ fontPreset: 'latin-cyrillic' })` for direct `.typ` compilation:

| Preset                  | Coverage                                                                                         |
| ----------------------- | ------------------------------------------------------------------------------------------------ |
| `latin-greek` (default) | The original subset: Latin, modern Greek, and selected punctuation, currency, math, and symbols. |
| `latin-cyrillic`        | The same subset plus Source Sans 3's Cyrillic glyphs in U+0400–U+052F. Greek is retained.        |
| `full`                  | All glyphs in the upstream Source Sans 3 files, including extended Greek.                        |

Only the selected preset's faces are loaded. The preset does not override explicit node fonts or set the font in handwritten Typst source; use `#set text(font: "Source Sans 3")` there. The `renderTypst` convenience function uses the default preset. No preset adds glyphs missing from Source Sans 3, such as `☀` or `⚠`; for additional coverage or branding, pass extra font bytes or URLs via `createTypstRenderer({ fonts })` and select them in the source.

## Convert Quill Delta to Typst

`deltaToTypst()` defaults to a `fontSize` of 12 pt, like the `Delta` nodes in both renderers.

```ts
import { deltaToTypst } from '@moritzloewenstein/pdf-lib/typst-util';

const source = deltaToTypst(
	{
		ops: [
			{ insert: 'Monatsübersicht' },
			{ insert: '\n', attributes: { header: 2 } },
			{ insert: 'Hinweise zur ' },
			{ insert: 'Dokumentation', attributes: { bold: true } },
			{ insert: '.\n' },
		],
	},
	{
		language: 'de',
		textAlign: 'justify',
		headings: {
			2: { fontSize: 14, weight: 'bold', marginTop: 8, marginBottom: 4 },
		},
	},
);
```

Quill heading levels 1–6 default to **bold**, with sizes of 1.6×, 1.4×, 1.25×, 1.15×, 1.05×, and 1× the body font size. The top margin is 0.6× the heading size and the bottom margin is 0.3×, so a heading sits closer to the text it introduces. Both `Delta` backends and `deltaToTypst` accept the same `headings` map: override any combination of `fontSize`, `weight` (`'bold'` or `'normal'`), `marginTop`, and `marginBottom` per level. Use `0` to remove a margin. Quill `size` on the block's terminating newline sets the block font size. Inline `size` is ignored; inline weight and other styling still apply.

Use `headingLevelMax` in either `Delta` backend or `deltaToTypst` to fit Quill headings below an existing document heading. With `headingLevelMax: 4`, H1 becomes H4, H2 becomes H5, and H3–H6 become H6. Styles are looked up using the resulting level. The default is `1`, which preserves the original levels.

On a `Delta` node, use `image: { marginTop, marginBottom, marginLeft, marginRight, maxWidth, maxHeight, type }` to style embedded images. All fields are optional. Margins default to `4` above, `1` below, and `0` on the left and right. Horizontal margins reduce the width available to the image; the independent width and height caps apply to the image itself. The image scales down proportionally to fit. `type` is the jsPDF fallback format when neither the embed nor its source extension supplies one (default `PNG`); Typst detects the format from the image data.

The converter handles paragraphs, headings, ordered and bullet lists, styled text, explicit links, and image inserts. When a Delta contains an image, use `imagePath` to map its source to a local Typst path, then provide the image bytes through `files` when compiling. Image dimensions follow the same length rules as node settings. Both `deltaToTypst` and the Typst `Delta` preserve an image's Quill `attributes.alt` as PDF alternative text; they do not infer it from image metadata. Unsupported formats and non-image embeds are ignored. Prepend a page setup or include the generated source in a Typst template as needed. The utility and Typst `Delta` share the same Delta-to-source implementation; existing jsPDF layouts are not translated.

Both node renderers and `deltaToTypst` accept explicit link targets that pass `URL.canParse` without a base URL. This is a syntax check, not a scheme allowlist; restrict schemes in your application if explicit targets are untrusted.

`Paragraph`, `Delta`, lists, and `deltaToTypst` detect bare `http://` and `https://` URLs within a single text run. Set `autoLinkBehavior` on the renderer, override it on a node, or pass it directly to `deltaToTypst`: `'linkUnstyled'` (default) keeps the text styling, `'link'` adds link styling, and `'none'` writes no automatic annotations. Explicit links are unaffected. `Text` and handwritten `.typ` keep their existing behavior; PDF viewers can still recognize URLs on their own.

## Rebuild the bundled engines

- **Yoga:** Run `bash yoga/build.sh` on Linux x64 to regenerate the checked-in module and notices. The script pins and verifies upstream Yoga and Emscripten. jsPDF uses Yoga web defaults for row wrapping, horizontal alignment and gaps. Explicit widths do not flex-shrink; PDF columns, text measurement and pagination retain their document-flow rules.
- **Typst:** With `rustup`, install the toolchain in `typst/wasm/rust-toolchain.toml` (including `wasm32-unknown-unknown` and `rust-docs`), then run `cargo +1.93.0 install --locked wasm-bindgen-cli --version 0.2.130`, `pnpm run build:typst`, and `pnpm run build`. `typst/wasm/Cargo.toml` and `Cargo.lock` pin the compiler. The JS glue and WASM are generated, not checked in; the package build includes them with their notices.

## Publish to npm

To release, bump the version in `package.json` and land the change on `main`. After CI checks pass, GitHub Actions publishes the public tarball with an npm provenance attestation. Pull requests do not publish, and pushes that keep an already-published version skip publishing.

Set `NPM_TOKEN` in the GitHub `npm` environment to a granular npm token with publish access and bypass 2FA enabled. For the first release, grant the token access to the `@moritzloewenstein` scope; after the package exists, you can restrict the token to this package.
