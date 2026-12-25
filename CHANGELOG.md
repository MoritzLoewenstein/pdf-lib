# Changelog

## 4.0.0

Typst now renders the document tree directly in Rust, locally and on the server. JavaScript validates the nodes and passes the document to the renderer once. Pagination and page references stay in Rust. The package ships one Typst WASM binary, about 7.25 MB gzipped, down from 9.33 MB for the 3.x markup compiler.

### Breaking changes for Typst

- Replace `/typst-direct` with `/typst` and remove `direct`. Browser builds use `/typst.wasm` and `wasmUrl` instead of `/typst-compiler.wasm`, `/typst-direct.wasm` and `directWasmUrl`.
- Pass nodes to `addPage`, `setHeader` and `setFooter`. Use `Ref` for page numbers and links, and `TableOfContents` settings for contents lists. Custom nodes and layout callbacks remain available only in `/jspdf`.
- Set explicit header and footer heights if you read `contentHeight`. Local Typst throws when a decoration has an automatic height. Diagnostics no longer include generated source positions. Use `path` when available.
- Removed `/typst-util`, including `renderTypst`, `createTypstRenderer` and `deltaToTypst`. Use `Delta` for Quill documents. Raw Typst source requires a separate compiler.
- Upgrade the remote client and worker together. The multipart request uses manifest version 2 and `document.json` instead of `main.typ` and `computations.json`.

See the [migration guide](https://moritzloewenstein.github.io/pdf-lib/usage-guide.html#upgrade-to-version-4) for examples and checks before rollout.

## 3.7.0

- **Breaking:** The `/jspdf` renderer now requires `@moritzloewenstein/jspdf@^6.0.0`. Install `@moritzloewenstein/svg-pdf@^0.2.0` for SVG support. Custom drawing code that called `addSvg` directly should use `renderSvg` from `@moritzloewenstein/jspdf/svg` instead.
- `Svg` now renders vector paths, gradients and selectable text in Node.js and browsers without a browser DOM. The jsPDF renderer reports skipped external images and other SVG warnings as `svg-warning` in `diagnostics.warnings`.
- Fixed misplaced links inside SVGs stretched with `objectFit: 'fill'` in jsPDF.

## 3.6.0

### Upgrading from 3.5.0

- **Breaking:** The `/jspdf` renderer now requires `@moritzloewenstein/jspdf@^5.1.0` and its image codecs instead of upstream `jspdf`. Custom nodes that use `renderer.doc` directly should pass font bytes to `addFont()` and use `toUint8Array()` instead of `output()`.
- **Breaking:** Replace `cellBorderWidth` with `cell: { borderWidth: … }` on `Grid`, `Table` and `TableOfContents`. The width still applies to all cells.
- **Breaking:** `setEndOfDocument(node)` no longer accepts a second argument. Move backgrounds and borders to the closing node or a wrapping `Column`. The background covers that box, even on a separate closing page. Removed `EndOfDocumentBackground`.
- **Breaking:** Renderer backgrounds now repeat at intrinsic size from the top left, just like box backgrounds. Set `backgroundSize: '100% 100%'` and `backgroundRepeat: 'no-repeat'` to restore page stretching.
- Update the remote Typst worker before using backgrounds. The worker now measures image dimensions on the server.

### Backgrounds and typography

- jsPDF and Typst support raster backgrounds on boxes and pages with `backgroundImage`, `backgroundSize`, `backgroundPosition` (including `backgroundPositionX` and `backgroundPositionY`) and `backgroundRepeat`.
- `Grid`, `Table` and `Cell` support background colors and images in both engines. Configure cell defaults with `cell`, `gridCell` or `tableCell`. `emptyCells: 'hide'` hides cell backgrounds as well as borders.
- Plain `Text` and headings support `letterSpacing`, `textTransform`, `whiteSpace`, `lineClamp` and `textOverflow` in both engines. With a fixed height, `textOverflow: 'ellipsis'` marks the last complete line without disabling wrapping. `lineClamp` adds an ellipsis automatically when it truncates text. Set `textOverflow: 'clip'` to omit it.

### jsPDF images

- Browser `Svg` nodes use jsPDF's built-in vector renderer. You no longer need to install `svg2pdf.js`. Embed images and styles in the SVG because the renderer ignores external references to them.
- jsPDF embeds 8-bit RGB and grayscale PNGs faster while preserving resolution, colors and transparency.

## 3.5.0

### Upgrading from 3.4.0

- **Breaking:** Rename `language` to `lang` on renderers, document metadata, text nodes and `deltaToTypst()` options. For example, use `{ lang: 'en-GB' }`. The BCP 47 tags and their effect on metadata and hyphenation are unchanged.
- **Breaking:** `lineHeight` now defaults to `1.4` instead of `1.2` and must be a finite number of at least `1`. Each normal line occupies `fontSize × lineHeight`, including the first and last lines. The font no longer sets a minimum distance between baselines. Recheck fixed heights and page breaks, especially with tight spacing.

### Paragraphs and rich text

- Use `textBox: 'trim-both cap alphabetic'` on a renderer, `Text` or heading to measure from capital height to baseline. Set `textBoxTrim` and `textBoxEdge` independently to trim one or both edges without changing baseline spacing. The new `line-height` playground example compares all 32 combinations.
- Inline title and page links respect trimmed text bounds. Typst uses a single link box for a title when the full reference fits and keeps wrapped titles clickable across lines.

### Typst performance

- Restored whole-program optimization for the bundled WebAssembly compiler. This reduces its size from 28.4 MB to 26.2 MB without changing the native worker.
- Typst skips a separate height measurement for top-aligned, padded text cells when the grid can paint their backgrounds. It also uses the requested line height directly for ordinary untrimmed text.
- The WebAssembly compiler groups layout queries when aging its cache, so consecutive documents can reuse decoded images even when pagination needs several passes.

### Documentation

- Search the Web Support matrix for HTML attributes and CSS properties to see which settings pdf-lib supports and where behavior differs from browsers.

## 3.4.0

### Experimental remote Typst rendering

- Import the renderer and nodes from `@moritzloewenstein/pdf-lib/typst-remote`. `await renderer.toFormData()` prepares one multipart request without loading a compiler or bundled fonts. Use `Ref` for page numbers and destinations. Keep `/typst` for JavaScript measurements and pagination callbacks.
- The self-hosted render service compiles PDFs with native Typst. Each API key controls allowed origins, resource limits, quotas and reusable files. The service reports layout and font errors with HTTP 422 and a JSON error code.
- Use `keyFile('logo.png')` to reuse a file saved for an API key. Set `delegateResources: true` to let the service fetch images and fonts from HTTPS origins allowed by the key. The client uploads resources by default.
- Pass `info` to a remote `Image` to supply known raster dimensions. Orientation defaults to 1. This avoids a metadata request when the service loads the image.

### Upgrading from 3.3.0

- **Breaking:** Length strings require the unit immediately after the number. Replace `'4 pt'` with `'4pt'`. Spaces still separate shorthand values such as `'4pt 8pt'`.
- **Breaking:** `PageSettings` no longer accepts `marginTop`, `marginBottom` or `breakAfter`. Set page margins on the renderer or use `padding` inside a `Page`. A dedicated page always ends its sheet.
- **Breaking:** On `Column` and `Page`, specify either `gap` or `rowGap`. TypeScript and both renderers reject specifying both, even when one is zero.
- **Check page breaks after upgrading.** Both engines now keep at least the font's own height between baselines and omit extra leading after the last line. A splittable `Row` starts in the space left on the current page, even if it would fit on the next one. Use `breakInside: 'avoid'` to keep it together.

### Layout and styling

- `padding` (including cell padding) and `borderRadius` accept two or four lengths as arrays or space-separated strings. The same syntax works for `margin` on the renderer and in `Delta.image`. For example, `padding: [4, 8]` and `padding: '4pt 8pt'` are equivalent. Use a single length for a uniform value. Individual sides and corners take precedence.
- `Row`, `Grid`, `Table` and `TableOfContents` accept a row gap followed by a column gap, for example `gap: [4, 12]`. `gridTemplateColumns` and `gridTemplateRows` also accept strings such as `'1fr 80pt'` and `'24pt auto'`.
- Colors now accept `#RGBA`, including in border shorthands. `#3698` expands to `#33669988`.
- Both engines honor `minHeight` when aligning children and stretched or rotated text. Wrapped rows can split between or within tracks. Node links cover the full box on each page, including padding and borders, without changing pagination. Inline links still cover only the linked text.

### Paragraphs and rich text

- Set `paragraph: { marginTop: 4, marginBottom: 8 }` on either renderer to style `Paragraph` nodes and ordinary Delta paragraphs. `Delta` and `deltaToTypst()` accept the same option. Override either edge independently, including with `0`. Adjacent paragraphs and headings use the larger adjoining margin, and margins drop at page breaks.
- Rich text preserves indentation, expands tabs to four spaces and respects nonbreaking spaces. Long words and URLs can wrap between grapheme clusters, including across styled runs. A single line can stay on either side of a page break.
- `deltaToTypst()` now uses the same default blue underline for explicit links as the renderers. Embedded Delta images and their links respect `textAlign`, margins, `maxWidth` and `maxHeight`.

### Images

- Both engines honor JPEG EXIF orientation when sizing and drawing images and support WebP and GIF alongside PNG and JPEG. jsPDF also accepts BMP. It converts WebP, GIF and BMP to JPEG, losing transparency and using only the first frame of animated GIFs. Use PNG to preserve transparency.
- When mixing a percentage and a keyword in `objectPosition`, put the horizontal position first, for example `'25% top'`.

### Rendering and benchmarks

- Both engines reuse border and padding calculations. jsPDF skips rich-text layout for eligible single-line table cells. Typst reuses layout checks and avoids redundant measurements for rows and wrapped cards.
- `pnpm run benchmark` now reports medians and variability across rotating workloads after warmup, with separate Typst startup and repeat timings. `pnpm run benchmark:charts` compares published releases and generates the README charts.

## 3.3.0

### Inline references and page numbers

- Use `Ref.title('#intro')` and `Ref.page('#intro')` for plain text or `Ref.titleLink('#intro')` and `Ref.pageLink('#intro')` for clickable references. Pass a reference directly to `Text`, combine it with strings in an array, or use it in a `Paragraph` run.
- Both engines resolve static heading titles before measuring forward references. Long titles wrap, and title links stay clickable across lines.
- Both engines now accept `Ref.page()` and `Ref.pages()` in header and footer `Text` nodes and styled `Paragraph` runs. The current page defaults to the digit count of the total (`01 / 10`). Use `Ref.page({ minDigits: 1 })` for unpadded numbers. Existing header and footer factories still work.

### Startup and rendering performance

- Import `init` from `@moritzloewenstein/pdf-lib/typst` to warm up the compiler and default upright font before the first render. Call `await init()` in Node.js or `await init({ wasmUrl })` in a browser. Initialization remains optional.
- Typst can resolve inline page numbers during layout and collect link destinations in the same query as pagination. It also uses bundled font metrics for eligible text runs even when the document includes custom fonts.
- Typst reuses nested measurement markup, skips decorative overlays in body measurements and derives eligible grid, row and column heights from known dimensions. It still checks children for overflow.
- Both engines reuse rounded border geometry. Typst precomputes curves in JavaScript when the box dimensions are known.

## 3.2.0

### Upgrading from 3.1.0

- **Breaking:** Replace `link` with `href` on nodes and rich text runs. Omit `href` instead of passing `null`. Quill Delta still uses `attributes.link`.
- If you host the Typst WASM file separately, deploy the new compiler alongside the JavaScript. The compiler now returns page counts and diagnostics and supports tagged contents lists.

### Navigation and pagination

- Set `id: 'intro'` on a destination and `href: '#intro'` on a link. `Link` accepts a fixed label or a factory that receives the destination page, document page count, fragment and optional heading title. An explicit width skips the initial factory call and reports overflow if the resolved text is too wide.
- `TableOfContents` spans pages and links titles and page numbers. Use automatic heading collection or supply entries, with either the default layout or a custom `Grid` factory. Automatic lists generate heading IDs; set `id: null` to exclude a heading. Typst tags the list and its entries for screen readers.
- `setHeader()` now accepts the same `{ pageNumber, totalPages }` factory as `setFooter()`. Both reserve space per page size and recalculate page breaks when measured heights differ from estimates. Repeating decorations can contain links but cannot define destinations.

### Rendering and resources

- Both output methods return `totalPages` and `metrics` alongside `pdf` and `diagnostics`. Metrics include layout and export timings, render passes and retry reasons, download counts and elapsed download time. Typst also reports compiler calls and timings, native warnings and errors, and source locations, hints and traces when available.
- Both renderers accept a custom `fetch` for remote images, SVGs and fonts. They can load sibling images concurrently, reuse downloads across renders on the same renderer and retry failed requests. Fixed-size images no longer need a download for `measure()`.
- jsPDF keeps page streams compressed on subsequent exports after drawing images. Typst can reuse pagination for unchanged documents with dynamic headers or footers.

## 3.1.0

### Upgrading from 3.0.0

- Browser builds now require `Uint8Array.fromBase64()` to decode embedded assets.
- If you host the Typst WASM file separately, update it alongside the JavaScript. The gzipped compiler grows from about 8.54 MB to 9.32 MB.

### Accessibility

- The Typst renderer now supports `pdfStandard: 'ua-1'` with a document `title` and `language`. Give figures alternative text or set `alt: ''` for decorative images. Failed accessibility checks return diagnostics instead of a fallback PDF.
- In tagged Typst PDFs, plain text can now appear directly in a table cell without an extra paragraph tag.

### Fonts

- Node layouts now load bundled fonts on demand. A regular paragraph downloads one Source Sans 3 file instead of four with jsPDF or two with Typst. Raw Typst and custom Typst nodes retain both variable fonts.
- Browser builds with code splitting now load the additional jsPDF standard-font metrics only when a standard family such as Helvetica is selected.
- Set `fontPreset: 'none'` on either renderer or `createTypstRenderer()` to skip bundled fonts. For node layouts, register each required face with `addFont()` and specify `fontFamily` when several families match. Missing or ambiguous faces stop rendering in this mode.

### Performance

- Typst measures simple labels and table cells directly in WASM using known metrics for bundled Source Sans 3 fonts. Custom fonts are still measured at render time.
- Typst generates less markup for repeated layouts and skips redundant layout passes for nested rows, flex columns, grids and explicit pages with dynamic footers.

## 3.0.0

Both engines now support flexible layouts, percentage widths, nested rich-text lists and a shared `Cell` for grids and tables. **Check page breaks after upgrading:** default widths and line spacing have changed.

### Breaking changes

| 2.0.0                                                        | 3.0.0                                                                                            |
| ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------ |
| `addNode(node)` / `addNodes(nodes)`                          | `add(node)` / `add(...nodes)` on renderers, rows, columns and pages                              |
| `new Heading(level, title)`                                  | `new Text(title, { headingLevel: level })` or `new H1(title)` through `new H6(title)`            |
| `DeltaHeadingStyle` / `DeltaHeadings`                        | `HeadingStyle` / `Headings`                                                                      |
| `new GridCell(...)` / `new TableCell(...)`                   | `new Cell(...)`                                                                                  |
| `GridCellSettings`                                           | `CellSettings`                                                                                   |
| `new ListItem(text)`                                         | A string or styled runs. `ListItem` is now a type only.                                          |
| `orderedList.marginLeft` / `unorderedList.marginLeft`        | `orderedList.paddingLeft` / `unorderedList.paddingLeft` on renderers, `Delta` and `deltaToTypst` |
| `'flex-start'`                                               | `'start'` for `justifyContent`, `alignItems` and `alignSelf`                                     |
| Typst `lineHeightFactor` / jsPDF `doc.setLineHeightFactor()` | Set `lineHeight` on the renderer or text node                                                    |
| `measure()` result                                           | `width`, `height` and `totalHeight` in points. The `lines` field is gone.                        |
| `renderImage()` / `renderSvg()`                              | Add `Image` / `Svg` nodes                                                                        |
| Parsed `blocks`                                              | Read `paragraph.content`, `list.items` or `delta.operations`                                     |

#### Layout defaults

`Node`, `Row` and `Column` fill the available width. In rows, auto-width children share the remaining space. Set `width: 100` to keep the previous 100 pt width. Both engines default to `lineHeight: 1.2`. Set `lineHeight: 1.15` on jsPDF `Text` nodes to retain their previous multiplier.

#### Nested lists

Replace `ListItem.children` with list nodes immediately after their parent item. Move `paddingLeft` and `gap` directly onto each list. Each level resolves its own padding and keeps its numbering across pages.

```ts
// 2.0.0
new OrderedList(
	[
		new ListItem('Prepare', [
			{
				type: 'unordered',
				items: [new ListItem('Paper'), new ListItem('Ink')],
			},
		]),
		new ListItem('Print'),
	],
	{ unorderedList: { marginLeft: 12, gap: 2 } },
);

// 3.0.0
new OrderedList([
	'Prepare',
	new UnorderedList(['Paper', 'Ink'], { paddingLeft: 12, gap: 2 }),
	'Print',
]);
```

#### Other migration notes

- Remove `alignSelf` from `Page` settings. `H1`–`H6` set their own level, so remove `headingLevel` from their settings.
- Remove `ImageSettings.type`, `DeltaSettings.image.type` and `DeltaAttributes.type`. Both engines detect PNG and JPEG from the bytes.
- `ColorInput` accepts `#RGB`, `#RRGGBB`, `#RRGGBBAA` or readonly RGB/RGBA tuples. Tuple alpha from 0 to 1 specifies opacity. Values above 1 through 255 specify a byte.
- List gaps and padding must be finite and nonnegative. Explicit heading sizes must be finite and positive.

### New features

- Distribute space with `flex`, `flexGrow` and `flexBasis`. Use percentages for `width`, `maxWidth` and `flexBasis`, or size rows and columns with `width: 'fit-content'`.
- Center or end-align children with `justifyContent`, `alignItems` and `alignSelf`. Pages support column gaps and alignment.
- Put rich text or layout nodes in `Grid` and `Table` cells. Rows stay together across page breaks. Typst preserves table tags and column header associations.
- Set `objectFit` and `objectPosition` on `Image` and `Svg`. Flex images default to `contain`.
- Use `textAlign: 'center'` or `'right'` on paragraphs, lists, `Delta` and `deltaToTypst`. List markers stay fixed. Override the document `language` on individual passages for regional hyphenation.
- Use `H1`–`H6` as classes and types. Import `HeadingSettings`, `PageMargins`, `DocumentMetadata`, `CellDefaults` and `Percentage` from the package root. Delta inputs can be readonly.

### Fixes

- Oversized, breakable flex content can span pages. Rows and lists report `horizontal-overflow` when they leave no room for text.
- `measure()` resolves percentages against the supplied width. An explicit page size takes precedence. `measure(page)` uses the width inside the page margins and returns the measured height of the content.
- Both engines handle shorthand hex colors and transparency consistently. Typst hyphenates left-aligned text when a language is set. jsPDF justifies wrapped list items and Delta headings.
- Paragraphs, lists and Delta nodes snapshot their inputs so editing the original arrays no longer changes what their public properties report.

## 2.0.0

Build a document once and render it with jsPDF or Typst. Built-in nodes no longer take a renderer, and your application decides where to save the PDF.

### Breaking changes

Both Node.js examples write `document.pdf`.

**1.1.0**

```ts
import { Renderer, Text } from '@moritzloewenstein/pdf-lib';

const renderer = new Renderer();
renderer.addNode(new Text(renderer, 'Hello'));
await renderer.save('document');
```

**2.0.0**

```ts
import { writeFile } from 'node:fs/promises';
import { Text } from '@moritzloewenstein/pdf-lib';
import { Renderer } from '@moritzloewenstein/pdf-lib/jspdf';

const renderer = new Renderer();
renderer.addNode(new Text('Hello'));
const { pdf, diagnostics } = await renderer.toUint8Array();
if (!pdf) throw new Error(diagnostics.errors[0].message);
await writeFile('document.pdf', pdf);
```

- Import nodes, shared types and `points()` from the package root. Import `Renderer`, `RendererOptions`, `CustomNode` and `LayoutNode` from `/jspdf` or `/typst`. Deep imports under `/dist/*` are closed, and TypeScript declarations omit internal rendering helpers.
- Remove the `renderer` argument from node constructors. For engine-specific drawing, extend that engine's `LayoutNode` and use `new CustomNode(() => new MyLayout())` to create a fresh layout for each placement.
- Both renderers drop `save()` and `SaveOptions`. Use `toArrayBuffer()` or `toUint8Array()` and check for `pdf: null` before writing, downloading or previewing the result.
- Replace Typst's `new Renderer({ fonts })` with `await renderer.addFont(source)` per file before measuring or rendering. The raw `/typst-util` API still accepts `createTypstRenderer({ fonts })`.
- `node.settings` now holds the values you supplied, including units such as `'25mm'`. Defaults can be absent. Read `pageBreak.settings.skipIfEmpty ?? true` for the effective page break setting. TypeScript requires node instances and exposes settings and children as readonly.
- Replace layout getters, `getTextWidth()` and `getTextHeight()` with `await renderer.measure(node, { width })`. The optional `width` sets the available parent width. The result describes the laid-out box in points, including wrapping and width constraints, rather than the unwrapped string.
- Use `children`, `children.length` and `children.at(-1)` instead of `Row.nodes`, `nodeLength` and `lastNode`. Remove `Row.wrap()`, `Row.wraps` and the `dontWrap` argument to `addNode()` and `addNodes()`. Rows and jsPDF text wrap during layout.
- `Page` no longer extends `Column`. Read `page.settings.size` instead of `page.size` and remove `breakInside` from page settings. Only `Text` and headings accept `width: 'fit-content'`.
- Read `pageWidth`, `pageHeight`, `contentWidth` and `contentHeight` directly on either renderer. Only jsPDF exposes `doc`. For Typst, set `renderer.lineHeightFactor` directly.

### New features

- Reuse the same built-in nodes in multiple positions, documents and engines. Pass children directly to `Column`, `Row` or `Page`, or append several nodes with `renderer.addNodes(nodes)`.
- `toUint8Array()` returns PDF bytes and diagnostics in browsers and Node.js.
- Import `MeasureOptions` and `Measurement` from the package root. Published declarations support TypeScript's `exactOptionalPropertyTypes`.

### Layout and behavior

- `Page` inherits the renderer's size instead of defaulting to A4. `addPage(page)` respects an explicit page size unless you override it. For factories, set the size on `addPage()` itself.
- Paragraphs, lists and `Delta` without an explicit width use their parent's inner width in both engines, including justified text.
- `measure()` checks dimensions, nesting and font families without changing render diagnostics. Render the document to check final page fit and overflow.

### Performance

- jsPDF compresses PDF streams by default, reuses wrapped text dimensions and prepares text layout once per table or grid instead of once per cell.
- Typst generates less markup and skips redundant measurements for text, nested layouts and images. Tables and grids reuse row heights calculated during validation.

## 1.1.0

### Breaking changes

- Both renderers now use PDF points for layout measurements and drawing coordinates, including custom jsPDF drawing. Remove calls to `toPDFUnit()`, `fromPDFUnit()` and `toPt()`. Numeric inputs still mean points. Replace Typst's `renderer.points()` with the `points` export, available from all three entry points. Use `points('10mm')` for calculations or pass `'10mm'` directly as a length.
- TypeScript now rejects unknown keys in node settings literals.
- Use `fontWeight: 'bold'` and `fontStyle: 'italic'` independently on `Text`, headings and rich text runs. Both also accept `'normal'`. Replace `fontWeight: 'bolditalic'` with both settings and rename `HeadingStyle.weight` to `fontWeight`.
- In rich text runs, replace `bold` and `italic` with the font settings above. Replace `underline` and `strikethrough` with `textDecorationLine: 'underline'`, `'line-through'`, `'underline line-through'` or `'none'`. Quill Delta keeps its original attributes.
- Replace `linkColor` and `underlineLinks` with `linkStyle: { color, textDecorationLine }`. Rename `underlineThickness` to `textDecorationThickness`; it applies to both underlines and strike-throughs.
- Replace `verticalAlign: 'top' | 'middle' | 'bottom'` with `alignContent: 'start' | 'center' | 'end'`, respectively. Replace `textOrientation: 'horizontal' | 'bottom-to-top'` with `writingMode: 'horizontal-tb' | 'sideways-lr'`.
- Use `'none'` instead of `'unset'` to remove a border or a single side.
- Replace `fillHeight: false` on a `Row` with `alignItems: 'flex-start'`. The default is `'stretch'`. Replace `fullHeight: true` on a child with `alignSelf: 'stretch'`. Use `'flex-start'` to opt out or `'auto'` to inherit the row setting.
- Replace `floatBottom: true` with `marginTop: 'auto'` on the last child of a fixed-height `Column`. Multiple auto margins share the free space equally.
- Rename `headingLevelMax` to `headingStartLevel` in `Delta` and `deltaToTypst()`. This is the output level for Quill H1.
- Replace `save(name, true)` with `save(name, { debug: true })` to preview a PDF in the browser.
- Replace `registerFont(name, style, weights)` with `await renderer.addFont(source)` per file. Pass a URL string or `Uint8Array`. Both engines detect the family, weight and style. To assign an alias, use `addFont(source, { fontFamily: 'Brand' })`. Typst accepts variable fonts; jsPDF requires static TrueType files.
- Without `fontFamily`, each text run uses the only family registered for its weight and style. If none or several match, it uses Source Sans 3. Multiple matches also produce an `ambiguous-font-family` warning.
- Supplied Source Sans 3 faces take priority over matching bundled faces. Both renderers report `fallback-font-overridden` once per render because a subset can reduce glyph coverage.
- An unknown `fontFamily` or `fallbackFont` now produces a `missing-font-family` error. `toArrayBuffer()` returns `pdf: null` and `save()` writes nothing.

### Spacing

- Set all four page margins with `new Renderer({ margin: '15mm' })`. Individual sides override `margin`.
- Use `gap` on `Column`, `Row`, `Grid` and `Table`. `rowGap` and `columnGap` override their respective axes. Column gaps add to collapsed margins, and wrapped rows use `rowGap` between lines. Gaps do not carry across page breaks.

### Runtime and images

- Node.js 26 and newer are supported without an exact patch version requirement.
- In Node.js, both renderers load PNG and JPEG images from paths and `file:`, HTTP(S), `data:` and `blob:` URLs.
