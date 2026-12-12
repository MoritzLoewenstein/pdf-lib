# Changelog

## 3.0.0 (unreleased)

- Set `language` on text, headings, paragraphs, lists and Delta nodes to override the document language. jsPDF selects the matching dictionary per passage, including British English and historical German spelling. Typst handles regional tags and hyphenates left-aligned text.
- **Breaking:** Replace `marginLeft` with `paddingLeft` in `orderedList` and `unorderedList` on the renderer, `Delta` and `deltaToTypst`. Set `paddingLeft` and `gap` directly on list nodes. Each nested list resolves its own padding, and diagnostics identify the original item index.
- `Paragraph`, lists, `Delta` and `deltaToTypst` now support `textAlign: 'center'` and `'right'` alongside `'left'` and `'justify'`. List markers stay fixed while text aligns in the remaining space. jsPDF now also justifies wrapped list items and Delta headings.
- **Breaking:** Read `Paragraph.content`, list `items` and `Delta.operations` instead of parsed `blocks`. These snapshots stay consistent with the PDF when you edit the original arrays. Delta inputs may be readonly.
- Both engines reject negative or nonfinite list spacing and invalid heading sizes. Lists now report `horizontal-overflow` when indentation and markers leave too little space for the text.
- **Breaking:** `ColorInput` accepts hex colors and readonly RGB/RGBA tuples. Both engines now handle shorthand hex and alpha consistently for text and links.
- `measure()` resolves percentages against the supplied width. An explicit page size takes precedence and excludes page margins from the result.
- Use `H1`–`H6` as classes and types. Import `HeadingSettings`, `PageMargins`, `DocumentMetadata` and `CellDefaults` from the package root.

- **Breaking:** `ListItem` is now a type only. Replace `new ListItem(text)` with a string or styled runs. Put nested lists directly after their parent, e.g. `new OrderedList(['Prepare', new UnorderedList(['Paper', 'Ink']), 'Print'])`. Each sublist can override inherited text and marker styles and keeps its own numbering across pages.
- **Breaking:** Use `add(node)`, `add(first, second)` or `add(...nodes)` instead of `addNode` and `addNodes` on renderers, rows, columns and pages. `addPage` still supports page factories and size overrides.
- **Breaking:** Replace `Heading(level, title)` with `new Text(title, { headingLevel: level })` or use `H1`–`H6` for fixed levels. Use `HeadingStyle` and `Headings` instead of `DeltaHeadingStyle` and `DeltaHeadings`.
- **Breaking:** Use `start` and `end` instead of `flex-start` and `flex-end`. `Page` now accepts column gaps and alignment settings and no longer accepts `flex`, `flexGrow`, `flexBasis` or `alignSelf`.
- **Breaking:** `measure()` returns only `width`, `height` and `totalHeight`. The removed `lines` field described different line breaks in each engine.
- **Breaking:** PNG and JPEG formats are detected from the bytes. Remove `ImageSettings.type` and `DeltaSettings.image.type`. Use `Image` and `Svg` nodes instead of the low-level `renderImage` and `renderSvg` methods.
- Set `lineHeight` on the renderer or override it on individual text nodes, headings, paragraphs, lists and Delta content. The shared default is `1.2` (previously `1.15` for jsPDF `Text`). This replaces Typst's mutable `lineHeightFactor` and jsPDF `doc.setLineHeightFactor()` for node layout.
- **Breaking:** `Node`, `Row` and `Column` now fill the available width instead of defaulting to 100 pt. In rows, auto-width children share the remaining space. Set `width: 100` to retain the old size.
- Use percentages for `width`, `maxWidth` and `flexBasis`, and `width: 'fit-content'` for rows and columns. Measurements still return PDF points.
- **Breaking:** Replace `GridCell` and `TableCell` with `Cell`, and `GridCellSettings` with `CellSettings`. Both `Grid` and `Table` now accept rich text or layout nodes in cells. Rows stay together across page breaks. Typst preserves table tags and column header associations.
- Share remaining row width or column height with `flex`, `flexGrow` and `flexBasis`. Wrapped rows distribute space independently on each line.
- Center or end-align children with `justifyContent`, `alignItems` and `alignSelf` in both engines. Columns also support `space-between` and horizontal stretching.
- Size and position artwork inside `Image` and `Svg` with `objectFit` and `objectPosition`. Flex images default to `contain` and keep their allocated row width when `maxHeight` caps the drawing.
- Oversized flex content can span pages. A row that leaves no width for content reports `horizontal-overflow` instead of clipping it.
- Playground examples now set `language: 'en'` for English hyphenation. The renderer default is unchanged.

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
