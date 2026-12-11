# jsPDF or Typst?

Choose **Typst** for native typesetting, tagged content or vector SVG in Node.js. Choose **jsPDF** for direct drawing or to avoid downloading the Typst compiler in a browser. Both expose the same document nodes, but line breaks and page counts can differ. Compare your document in the [Playground](./playground.html).

| Feature        | Typst (`/typst`)                                                                                              | jsPDF (`/jspdf` or root)                                                               |
| -------------- | ------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| Setup          | Bundled WASM compiler. Pass `wasmUrl` in browsers. Compilation runs on the calling thread.                    | Install the [jsPDF peers](./usage-guide.md#install-for-jspdf). No Typst compiler.      |
| Layout         | Native blocks, grids and page flow. Synchronous text sizes are estimates; `lines` reflects explicit newlines. | Yoga positions row children. The renderer measures text and splits content into pages. |
| PDF structure  | Tagged headings and tables. `Image` and `Svg` use `alt`; Quill images use `attributes.alt`.                   | Untagged. Headings and repeated table headers are visual only.                         |
| Custom drawing | Generate Typst source for body nodes.                                                                         | Draw through `renderer.doc` in `render(x, y)`.                                         |
| Vector SVG     | Node.js and browsers.                                                                                         | Requires a browser DOM and `svg2pdf.js`.                                               |

## Text and fonts

Both renderers accept `title`, `author` and `language`. Use a language code such as `de` for German. Typst passes it to native text layout and allows a `Delta` to override it. jsPDF uses the document language for wrapping even if its metadata writer does not recognize the code.

jsPDF loads hyphenation dictionaries on demand for `ca`, `da`, `de`, `en`, `en-GB`, `es`, `fi`, `fr`, `gl`, `it`, `nl`, `pl`, `pt` and `sv`. Regional codes fall back to the base language. Other languages wrap without dictionary hyphenation.

Both bundle Source Sans 3. Typst uses variable faces; jsPDF uses static regular, bold, italic and bold italic faces. A jsPDF `Delta` fallback must be a registered Identity-H TrueType family.

Register one face at a time with `await renderer.registerFont('Report', 'bold', bytes)`. Pass a `Uint8Array` or a URL string. jsPDF uses the supplied family and style and requires `Uint8Array.prototype.toBase64()`. Typst uses the font's embedded family and style. It also accepts bytes or URLs in `new Renderer({ fonts })`. The styles for `registerFont` and `Text.fontWeight` are `normal`, `bold`, `italic` and `bolditalic`.

## Tables and accessibility

Use `Table` for data and `Grid` for layout. Both engines repeat `headerRows` on continuation pages. Typst marks these rows as column headers (`TH`) even on a single page. Without `headerRows`, it still tags the table and data cells (`TD`). `Grid` has no table tags.

Neither node API supports first-column row headers. Bold text in a data cell does not make it a header. Structure tags alone do not guarantee PDF/UA conformance.

## Images and SVG

In Node.js, both engines load PNG and JPEG images from local paths and `file:`, HTTP(S), `data:` or `blob:` URLs. With explicit dimensions, Typst decodes the bytes directly and ignores the raster `type` hint.

Typst fits SVG artwork proportionally inside its viewport. jsPDF follows the SVG's `preserveAspectRatio`. Use the node's `link` for a clickable graphic across engines. Internal SVG links may be lost, and neither engine turns `<title>` or `<desc>` into PDF alternative text automatically.

Use trusted SVG only. The jsPDF converter can load external resources. Embed assets and test filters, clipping, fonts and other browser-specific features with your actual artwork.

## Custom nodes

Typst's `renderer.doc` exposes page dimensions and `setLineHeightFactor()`. The coordinate hook runs only for headers and footers. For body nodes, override `content()` to insert trusted Typst inside the usual styled box, or `toTypst()` to replace the box. `Node.split()` does not expose native page fragments.

For full control over page setup and decorations, [compile a Typst document](./usage-guide.md#compile-a-typst-document) instead of inserting page commands into a node.
