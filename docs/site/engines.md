# jsPDF or Typst?

Both engines expose the same node-building API, not the same PDF output. Choose an engine for your text, runtime, and integration needs; check representative documents before migrating.

## Tradeoffs

**Choose jsPDF for a smaller browser payload and direct drawing; choose Typst for native typesetting.** jsPDF doesn't download the Typst compiler (about 26 MB before HTTP compression). Typst computes wrapping and pagination using its own font metrics; jsPDF lays out the boxes itself and draws at explicit positions. Neither is an HTML/CSS engine, and neither guarantees the same line or page breaks as the other.

| Choose                                  | When it fits                                                                                               | What to plan for                                                                                                                                                                                                |
| --------------------------------------- | ---------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Typst** (`/typst`)                    | You need native shaping and language-aware hyphenation, tagged headings and tables, or vector SVG in Node. | The package ships a WebAssembly compiler. Supply its URL in a browser and consider a Worker: compilation runs on the calling thread. Use native Typst rather than direct jsPDF drawing for custom body content. |
| **jsPDF** (`/jspdf` or the root import) | You need an existing jsPDF integration, access to the underlying document, or coordinate-based drawing.    | Install the jsPDF peers. The output is untagged, its text wrapping and page breaks are not interchangeable with Typst's, and SVG requires a browser DOM plus `svg2pdf.js`.                                      |

See [package exports][package], the [Typst compiler wrapper][compiler], and the [jsPDF renderer][jspdf-renderer]. Both ship Source Sans 3 with the same `fontPreset` choices. Typst loads two variable faces (normal and italic, weights 200–900); jsPDF loads static regular, bold, italic, and bold italic faces. The `full` preset covers the upstream font, not every Unicode glyph. [Font assets][fonts].

## Differences by node

### Renderer and custom Node

- **Metadata and language.** Both accept `title`, `author`, and `language`. jsPDF also selects hyphenation dictionaries for justified and legacy text wrapping from language or locale codes such as `de-DE`; unknown languages wrap without dictionary hyphenation. Its metadata writer only accepts built-in codes. Typst sets the native text language, which also affects shaping and hyphenation. [jsPDF language handling][jspdf-metadata] · [Typst document source][typst-metadata].
- **Custom drawing.** jsPDF exposes the actual jsPDF instance at `renderer.doc` and invokes coordinate-based `render(x, y)` hooks. Typst's `doc` is a compatibility object with page dimensions and `setLineHeightFactor()`, not a jsPDF instance. For body nodes use `toTypst()` or override `content()` to keep the parent's box styling. Typst invokes the coordinate hook for header and footer decoration placement, not normal body flow; `Node.split()` does not expose the fragments Typst creates. [jsPDF flow][jspdf-flow] · [Typst renderer][typst-renderer] · [Typst node hooks][typst-hooks] · [Decoration placement][typst-decoration].
- **Custom fonts.** On jsPDF, `registerFont(name, style, weights)` fetches `/pdf/<name>-<weight>.ttf` and registers the selected style and weight under `name`. Typst's compatibility method fetches the same paths but ignores the `style` argument; the compiler uses the font's embedded family and style. Typst also accepts extra font bytes or URL strings via `Renderer({ fonts })`. [jsPDF registration][jspdf-fonts] · [Typst registration][typst-fonts] · [Compiler options][compiler].

### Row, Column, Page, and PageBreak

jsPDF uses Yoga for `Row` wrapping, alignment, and gaps, and the renderer invokes `split()` to paginate the box tree. Typst groups a `Row`'s wrapped lines and emits native grids for the tracks; it emits native breakable blocks for `Column` and delegates fragmentation to Typst. Neither engine flex-shrinks a wide child. The explicit `Page` and weak/strong `PageBreak` rules are shared, but automatic flow around them can end up on different pages. [jsPDF row layout][jspdf-row] · [jsPDF flow][jspdf-flow] · [Typst column and row layout][typst-boxes] · [Page-break tests][breaks].

### Text, Heading, and H1–H6

jsPDF measures `Text` in the selected PDF font. Horizontal justified text with a numeric or omitted width uses `fast-justify` and the document language. Other text uses greedy dictionary hyphenation when its language has a dictionary, or `splitTextToSize()` otherwise. This includes constrained `fit-content` and left/right/center alignment, which keeps natural spacing. Computed lines and spacing survive page fragmentation. Typst emits native text, so wrapping and page breaks may differ. Its synchronous `lines` reports explicit newline breaks, not the native wrap points, and synchronous sizes are estimates. Typst maps the `fontWeight` string to bold and italic flags; `Text` is not a variable-weight slider. `Heading` and `H1`–`H6` emit native heading tags in Typst; jsPDF applies visual styling only. [jsPDF text][jspdf-text] · [Typst text and headings][typst-text].

### Paragraph, OrderedList, UnorderedList, and Delta

The input nodes and `ListItem` values are shared. jsPDF uses `fast-justify` for ordinary justified rich-text paragraphs, preserving styled runs, fallback glyphs, links, and computed advances across pages. Legacy rich-text wrapping, including left-aligned paragraphs, lists, and headings, uses the same language dictionaries with greedy line breaks. Formatting boundaries are not word breaks, and hyphens use the preceding text's style. Table-cell overflow checks remain strict. A `Delta` fallback font override must be a registered Identity-H TrueType family. Typst emits native paragraphs, lists, and headings, and passes its fallback font as part of a font-family list. Both Delta backends and `deltaToTypst()` ignore Quill operation `font` and `size`; node/converter `fontFamily`, `fontSize`, and heading configuration still apply. `Delta({ language })` can override the renderer's language in Typst; jsPDF uses the document language. For Quill images, jsPDF uses `image.type` as a fallback format hint, while Typst detects the format and preserves `attributes.alt` in the PDF structure. [Shared Delta settings][delta-settings] · [jsPDF rich-text fallback][jspdf-delta] · [Typst rich-text rendering][typst-delta] · [Alt-text tests][alt-tests].

### Grid, Table, GridCell, and TableCell

Cells have the same content and padding API, but jsPDF measures tracks and repeats `headerRows` in its own paginator; neither `Grid` nor `Table` is tagged there. Typst emits a native `grid` for `Grid` (no table tags) and a native `table` for `Table`. Its `headerRows` are repeated and tagged as column headers, even in a single-page table. First-column row headers are not supported. [jsPDF table fragments][jspdf-table] · [Typst table source][typst-table] · [Table accessibility review][table-review].

### Image and Svg

- **`Image`:** In Node, jsPDF's raster loader accepts PNG or JPEG from local paths or HTTP(S). Typst takes local paths and `file:` URLs in Node, or fetches HTTP(S), data or blob URLs. In plain Node, Typst's automatic raster sizing reads PNG or JPEG dimensions; with explicit dimensions the compiler decodes the supplied bytes directly. Typst ignores the raster `type` hint and uses `alt` for a PDF Figure description; jsPDF does not write alt text. [jsPDF raster loaders][jspdf-raster] · [Typst asset loading][typst-assets] · [Typst Image and Svg source][typst-images].
- **`Svg`:** Both embed vector content. Typst works in Node and the browser and fits the artwork inside its viewport without stretching. jsPDF follows the SVG's `preserveAspectRatio` via `svg2pdf.js` and requires a real browser DOM. Both support the node's `link`; the checked SVG's internal `<a>` link survives in jsPDF but not Typst. Typst uses the explicit `alt` option for a Figure description; `<title>` and `<desc>` in the XML are not automatically promoted. Use trusted SVG and test your actual artwork; neither engine implements the full browser SVG specification. [jsPDF SVG integration][jspdf-svg] · [Typst Image and Svg source][typst-images] · [SVG compatibility notes][svg-notes] · [SVG tests][svg-tests].

Compare the same document in the [Playground](./playground.html), or look up a node's settings in the [Reference](./reference.md).

[package]: https://github.com/MoritzLoewenstein/pdf-lib/blob/main/package.json
[compiler]: https://github.com/MoritzLoewenstein/pdf-lib/blob/main/typst/compiler.ts
[fonts]: https://github.com/MoritzLoewenstein/pdf-lib/blob/main/shared/font-assets.ts
[jspdf-renderer]: https://github.com/MoritzLoewenstein/pdf-lib/blob/main/jspdf/Renderer.ts#L87-L170
[jspdf-metadata]: https://github.com/MoritzLoewenstein/pdf-lib/blob/main/jspdf/Renderer.ts#L147-L165
[typst-metadata]: https://github.com/MoritzLoewenstein/pdf-lib/blob/main/typst/renderer.ts#L627-L632
[jspdf-flow]: https://github.com/MoritzLoewenstein/pdf-lib/blob/main/jspdf/Renderer.ts#L870-L1020
[typst-renderer]: https://github.com/MoritzLoewenstein/pdf-lib/blob/main/typst/renderer.ts#L86-L97
[typst-hooks]: https://github.com/MoritzLoewenstein/pdf-lib/blob/main/typst/nodes.ts#L233-L265
[typst-decoration]: https://github.com/MoritzLoewenstein/pdf-lib/blob/main/typst/renderer.ts#L374-L396
[jspdf-fonts]: https://github.com/MoritzLoewenstein/pdf-lib/blob/main/jspdf/Renderer.ts#L194-L215
[typst-fonts]: https://github.com/MoritzLoewenstein/pdf-lib/blob/main/typst/renderer.ts#L195-L211
[jspdf-row]: https://github.com/MoritzLoewenstein/pdf-lib/blob/main/jspdf/Row.ts#L194-L268
[typst-boxes]: https://github.com/MoritzLoewenstein/pdf-lib/blob/main/typst/nodes.ts#L408-L695
[breaks]: https://github.com/MoritzLoewenstein/pdf-lib/blob/main/tests/page-break.test.ts
[jspdf-text]: https://github.com/MoritzLoewenstein/pdf-lib/blob/main/jspdf/Text.ts#L17-L211
[typst-text]: https://github.com/MoritzLoewenstein/pdf-lib/blob/main/typst/nodes.ts#L697-L842
[delta-settings]: https://github.com/MoritzLoewenstein/pdf-lib/blob/main/shared/types.ts#L177-L203
[jspdf-delta]: https://github.com/MoritzLoewenstein/pdf-lib/blob/main/jspdf/Delta.ts#L287-L395
[typst-delta]: https://github.com/MoritzLoewenstein/pdf-lib/blob/main/typst/nodes.ts#L1020-L1129
[alt-tests]: https://github.com/MoritzLoewenstein/pdf-lib/blob/main/tests/pdf-integration.test.ts#L713-L766
[jspdf-table]: https://github.com/MoritzLoewenstein/pdf-lib/blob/main/jspdf/Table.ts#L156-L310
[typst-table]: https://github.com/MoritzLoewenstein/pdf-lib/blob/main/typst/table.ts#L95-L148
[table-review]: https://github.com/MoritzLoewenstein/pdf-lib/blob/main/docs/table_review.md
[jspdf-raster]: https://github.com/MoritzLoewenstein/pdf-lib/blob/main/jspdf/Renderer.ts#L349-L498
[typst-assets]: https://github.com/MoritzLoewenstein/pdf-lib/blob/main/typst/renderer.ts#L250-L342
[typst-images]: https://github.com/MoritzLoewenstein/pdf-lib/blob/main/typst/nodes.ts#L845-L919
[jspdf-svg]: https://github.com/MoritzLoewenstein/pdf-lib/blob/main/jspdf/Renderer.ts#L319-L342
[svg-notes]: https://github.com/MoritzLoewenstein/pdf-lib/blob/main/README.md#render-vector-svgs
[svg-tests]: https://github.com/MoritzLoewenstein/pdf-lib/blob/main/tests/svg.test.ts#L110-L157
