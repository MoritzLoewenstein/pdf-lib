# Changelog

## Unreleased

- Breaking: Import nodes, shared types and `points()` from `@moritzloewenstein/pdf-lib`. The root no longer loads jsPDF. Import `Renderer`, `RendererOptions`, `CustomNode` and `LayoutNode` from `/jspdf` or `/typst`. These entry points no longer re-export shared nodes or types.
- Breaking: Drop the first `renderer` argument from node constructors. Use `renderer.addNode(new Text('Hello'))`. Reuse the same tree in multiple positions, documents and engines.
- Breaking: Use `await renderer.measure(node, { width })` instead of reading layout properties on nodes. The optional width sets the available parent width. Measurements describe one placement before pagination.
- Breaking: For engine-specific drawing, extend the engine’s `LayoutNode` and use `new CustomNode(() => new MyLayout())` to create a fresh layout per placement.
- Paragraphs and lists without a width now fit their parent’s inner width in both engines.
- Breaking: `Row.addNode()` and `Row.addNodes()` no longer take `dontWrap`. Rows and jsPDF text wrap during layout preparation, so adding a child no longer computes line breaks immediately.
- Breaking: Both renderers drop `save()` and `SaveOptions`. Use `toArrayBuffer()` or the new `toUint8Array()` and let your application write, download or preview the returned PDF.
- jsPDF now compresses PDF streams by default.
- jsPDF renders plain text and nested layouts faster by reusing wrapped text dimensions during layout and pagination.
- jsPDF prepares tables and grids faster by setting up text layout once per table or grid instead of once per cell.
- Typst renders text, tables, nested layouts and images faster by avoiding redundant layout measurements and generating less Typst markup.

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
