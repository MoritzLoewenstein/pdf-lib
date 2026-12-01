# Changelog

## 2.0.3

- **Breaking:** Rename `Row` and `SplittableRow` option `minSpaceBetween` to `columnGap`. It now reserves one minimum gap per pair of adjacent columns in both renderers, including with `justify: 'space-between'` and when wrapping. To preserve a previously doubled Typst minimum with `space-between`, double the old value when migrating.

## 2.0.2

- Typst `addPage()` callbacks now receive the measured header and footer space for the page orientation through `totalPageMargins`, so content can be sized to fit explicit pages with dynamic footers.

## 2.0.1

- `headingLevelMax` shifts Quill headings to fit the document hierarchy in both `DeltaNode` backends and `deltaToTypst`. For example, `4` maps H1 to H4, H2 to H5, and H3–H6 to H6.

## 2.0.0

Changes since the published 1.5.12 release.

### Breaking changes and migration

- **Runtime:** Node.js 26 or newer is required. Browser use of the jsPDF backend requires native `Uint8Array.prototype.toBase64()` for font encoding.
- **Page layout:** Replace renderer `marginLeft` and `marginBottom` with `insetLeft` and `insetBottom`. The new `insetTop`, `insetRight`, `insetBottom`, and `insetLeft` default to 36 design units (approximately 36 pt) each. Header, body, and footer share the same horizontal frame, including on explicitly oriented pages. Use `renderer.contentWidth` to size full-width nodes; existing explicit widths are not resized. Set any inset to `0` to opt out on that edge.
- **Header and footer spacing:** Replace `setHeaderNode(node, { margin })` with `{ marginBottom }`. To preserve the old footer position, add the former footer `{ margin }` to `insetBottom` and set `marginTop: 0` on the footer. The new header `marginBottom` and footer `marginTop` default to 12 design units when the corresponding node exists; they create space outside the node without moving it. Node padding (`paddingX`, `paddingTop`, `paddingBottom`) remains inside the box and is unchanged.
- **Fonts:** Bundled **Source Sans 3** replaces the previous jsPDF default/fallback setup, including the separate symbol fallback. This changes glyph coverage, line wrapping, and potentially page breaks. `fontPreset` selects `latin-greek` (default), `latin-cyrillic`, or `full` in both backends and when creating a Typst compiler. The `full` preset still only includes glyphs available in Source Sans 3.
- **Public exports:** The root import still uses jsPDF and is an alias for `/jspdf`. `convertColor` and `base64Encode` are no longer public exports; the `/dist/util.*` deep import is also blocked. Use the platform's `Uint8Array#toBase64()` for encoding and your own color conversion if needed.

### Typst backend and tools

- **`/typst`** adds the node-based renderer backed by Typst 0.15.1, with native text shaping, hyphenation, line wrapping, and page flow. Set `language` for language-specific layout. The backend supports repeating headers and footers, numbered footer factories, and explicit pages with a different orientation. It is not a pixel-identical jsPDF replacement: `renderer.doc` only exposes page geometry and line-height configuration; custom body nodes use `toTypst()` rather than drawing with jsPDF coordinates.
- **`/typst-util`** adds `deltaToTypst()` for converting Quill content to Typst source, `renderTypst()` for compiling source, and `createTypstRenderer()` for reusing a compiler with custom fonts or a browser WASM URL. Compilation accepts per-document virtual files for includes and assets. Install the optional `@myriaddreamin/typst.ts` and `@myriaddreamin/typst-ts-web-compiler` peers (both `0.8.0-rc4`) to compile PDFs. Neither jsPDF rendering nor Delta-to-source conversion requires them.
- **Accessible Typst output:** `TextNode` headings produce PDF heading tags. Use `altText` on Typst `Image` nodes or Quill `attributes.alt` on image inserts to add PDF alternative text. The latter also works through `deltaToTypst()`.

### Rendering and layout

- **Shared settings across backends:** `TextNode` and `DeltaNode` share configurable heading styles, and `deltaToTypst()` accepts the same heading-level overrides. `TextNode` supports `verticalAlign` independently from `textAlign`, including rotated labels. Explicit links are validated consistently across both backends and the converter; plain text is not autolinked. `RendererOptions`, `TextNodeSettings`, `DeltaNodeSettings`, and heading/font types are available from the public entry points.
- **Typst text flow:** Font-aware line spacing better matches jsPDF for text nodes and rich text, avoids clipped first-line accents, and keeps wrapped headings with the following content. Quill heading margins and leading blank paragraphs are dropped at page boundaries while interior spacing is kept. Quill lists use more compact indentation; rich-text underlines use the bundled font's metrics while custom fonts retain native Typst underline metrics.
- **Last-page blocks:** Body backgrounds that fill the last page stop before the reserved footer area, and end-of-document backgrounds use the inset-adjusted content width.

See the [README](README.md) for migration examples and backend-specific setup.
