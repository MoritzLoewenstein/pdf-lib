# jsPDF or Typst?

Choose **Typst** for native typesetting or tagged content. Choose **jsPDF** for direct drawing or to avoid downloading the Typst compiler in a browser. Both accept the same document nodes from the package root, but line breaks and page counts can differ. Compare your document in the [Playground](./playground.html).

To use Typst without downloading its compiler in the browser, [render on a server](./usage-guide.md#render-typst-on-a-server) with the experimental `/typst-remote` entry point. It has its own nodes and sends document content to a service you host. Choose one of the two local renderers below if the document must stay on the device.

| Feature        | Typst (`/typst`)                                                                           | jsPDF (`/jspdf`)                                                                       |
| -------------- | ------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------- |
| Setup          | Bundled WASM compiler. Pass `wasmUrl` in browsers. Compilation runs on the calling thread. | Install the [jsPDF peers](./usage-guide.md#install-for-jspdf). No Typst compiler.      |
| Layout         | Native blocks, grids and page flow. `measure()` uses Typst for auto-sized text.            | Yoga positions row children. The renderer measures text and splits content into pages. |
| PDF structure  | Tagged headings, tables and contents lists. Figures support alternative text.              | Untagged. Headings and repeated table headers are visual only.                         |
| Custom drawing | Generate Typst source for body nodes.                                                      | Draw through `renderer.doc` in `render(x, y)`.                                         |
| Vector SVG     | Node.js and browsers.                                                                      | Node.js and browsers with jsPDF 6 and `@moritzloewenstein/svg-pdf`.                    |

## Text and fonts

Both renderers accept `title`, `author` and `lang`. Set a BCP 47 tag such as `en-GB` on the renderer for document metadata and hyphenation. Override `lang` on `Text`, `H1`–`H6`, `Paragraph`, lists or `Delta` without changing the document metadata. Typst receives the language, script and two-letter region separately and enables hyphenation even for left-aligned text.

jsPDF loads dictionaries on demand for `ca`, `da`, `de`, `de-1901`, `de-CH-1901`, `en`, `en-GB`, `es`, `fi`, `fr`, `gl`, `it`, `nl`, `pl`, `pt` and `sv`. `en` uses US patterns and `de` uses the 1996 spelling rules. `en-Latn-GB` selects British English; `de-AT` falls back to German. Unsupported languages wrap without dictionary hyphenation, even if the document uses a supported language.

Both renderers load Source Sans 3 on demand when measuring or rendering nodes. jsPDF loads separate regular, bold, italic and bold italic files. Typst uses one variable file for upright text (including bold) and another for italics. Paragraphs and lists also use the upright face for base metrics. Raw Typst and custom Typst nodes can request either style dynamically, so they keep both files available. A jsPDF `Delta` fallback must be a registered Identity-H TrueType family.

Pass a `Uint8Array` or a URL string to `addFont()` for each file. Both engines read the family, weight and style from the font. Set `fontWeight` and `fontStyle` on the text, not on `addFont()`.

```ts
await renderer.addFont(regularBytes);
await renderer.addFont(boldBytes);
renderer.add(
	new Paragraph([{ text: 'Total: ' }, { text: '42', fontWeight: 'bold' }]),
);
```

Without `fontFamily`, each run uses the only family added for its weight and style, even if adjacent runs use different families. If none match, it uses Source Sans 3. If several match, the renderer uses Source Sans 3 and adds an `ambiguous-font-family` warning to `diagnostics.warnings` once per affected weight and style.

Set `fontFamily: 'Source Sans 3'` to select the default family explicitly. For custom fonts, use the embedded family name or register an alias with `await renderer.addFont(bytes, { fontFamily: 'Brand' })` and set `fontFamily: 'Brand'` on the node.

If you supply a Source Sans 3 face, it takes priority for its weight and style. For example, replacing regular leaves the bundled bold and italic faces available. Both renderers report `fallback-font-overridden` once per render. A subset may lack glyphs that the original face covered. Typst recognizes the embedded Source Sans 3 family even if you assign a different alias.

An unknown `fontFamily` or `fallbackFont` stops rendering. Check `diagnostics.errors` for `missing-font-family` and the affected node’s `path`. Register the font or correct the name before rendering again.

jsPDF requires static TrueType files and `Uint8Array.prototype.toBase64()`. Typst also accepts variable fonts. In both engines, call `await renderer.addFont(source)` for each file before measuring or rendering. Only the raw Typst compiler, `createTypstRenderer()` from `/typst-util`, accepts a `fonts` array.

### Skip the bundled fonts

With `fontPreset: 'none'`, neither engine loads Source Sans 3, even as a fallback. You can supply it yourself without an override warning. Image-only documents need no fonts. For text, register each required weight and style before `measure()` or rendering.

jsPDF also accepts `helvetica`, `times`, `courier`, `symbol` and `zapfdingbats` as explicit families. These standard PDF fonts remain available with `'none'`. The PDF references only the ones you use, without embedding font files. pdf-lib loads the additional standard-font metrics only when you select a standard family.

If no face matches, rendering fails with `missing-font-family`. If several families match, `ambiguous-font-family` becomes an error: set `fontFamily` on the node. `measure()` rejects in both cases. Check that your fonts cover the text. jsPDF warns with `missing-glyph` when it detects unsupported characters without a fallback. The Typst compiler does not expose glyph warnings on successful renders.

For raw Typst, use `createTypstRenderer({ fontPreset: 'none', fonts: [bytes] })` and select the embedded family in your source. The node-level checks do not apply to raw source.

## Tables and accessibility

Use `Table` for data and `Grid` for layout. Both engines repeat `headerRows` on continuation pages. Typst marks these rows as column headers (`TH`) even on a single page. Without `headerRows`, it still tags the table and data cells (`TD`). `Grid` has no table tags.

Neither node API supports first-column row headers. Bold text in a data cell does not make it a header. Structure tags alone do not guarantee PDF/UA conformance.

### PDF/UA-1 export

Set `pdfStandard: 'ua-1'` on the Typst renderer to enable Typst's accessibility checks and PDF/UA-1 metadata. Supply a non-empty `title` and `lang`. Without this option Typst still tags the PDF, but does not declare PDF/UA conformance. jsPDF does not support this option.

```ts
import { H1, Text } from '@moritzloewenstein/pdf-lib';
import { Renderer } from '@moritzloewenstein/pdf-lib/typst';

const renderer = new Renderer({
	pdfStandard: 'ua-1',
	title: 'Quarterly report',
	lang: 'en-GB',
});
renderer.add(new H1('Sales'), new Text('Sales rose by 5%.'));
const { pdf, diagnostics } = await renderer.toUint8Array();
if (!pdf)
	throw new Error(diagnostics.errors.map((error) => error.message).join('\n'));
```

Start headings at `H1` and avoid skipping levels. Describe meaningful `Image` and `Svg` nodes with `alt` and Quill images with `attributes.alt`. In PDF/UA-1 mode, an explicit `alt: ''` keeps decorative artwork visible but excludes it from the reading order. Omitting `alt` on a figure fails export. The renderer returns `pdf: null` and reports errors in `diagnostics.errors` instead of producing a fallback PDF.

Validate the result with a PDF/UA-1 checker such as veraPDF. Review reading order, contrast and alternative text manually.

## Images and SVG

Use `Image` for JPEG, PNG, WebP and GIF in both engines. jsPDF also accepts BMP. Both engines detect the format from the bytes and honor JPEG EXIF orientation when sizing and drawing images. In Node.js, use local paths or `file:`, HTTP(S), `data:` or `blob:` URLs. Use `Svg` for vector artwork.

jsPDF converts WebP, GIF and BMP to JPEG, so it loses transparency and uses only the first frame of animated GIFs. Use PNG for transparency across engines. jsPDF embeds original JPEG bytes, including any EXIF metadata. Strip sensitive metadata such as GPS coordinates before sharing the PDF.

Typst fits SVG artwork proportionally inside its viewport. jsPDF follows the SVG's `preserveAspectRatio`. Use the node's `href` for a clickable graphic across engines. Internal SVG links may be lost, and neither engine turns `<title>` or `<desc>` into PDF alternative text automatically.

Use self-contained SVGs. jsPDF 6 skips external images inside SVGs and reports rendering warnings as `svg-warning` in `diagnostics.warnings`. Filters and masks are unsupported. For pdf-lib 3.6.0 with jsPDF 5.1, SVG rendering requires a browser DOM.

## Custom nodes

Built-in nodes work in either engine. For custom drawing, import `LayoutNode` and `CustomNode` from the target engine. Return a new layout from the factory for every placement. Use `this.renderer` in the drawing method, after the renderer has attached the layout.

```ts
import { CustomNode, LayoutNode } from '@moritzloewenstein/pdf-lib/typst';

class Badge extends LayoutNode {
	protected async content() {
		return '#box(fill: yellow, inset: 3pt)[Draft]';
	}
}
const badge = new CustomNode(() => new Badge());
```

In jsPDF, override `render(x, y)` to draw through `this.renderer.doc`. In Typst, the coordinate hook runs only for headers and footers. For body nodes, override `content()` to insert trusted Typst inside the styled box, or `toTypst()` to replace the box.

For full control over page setup and decorations, [compile a Typst document](./usage-guide.md#compile-a-typst-document) instead of inserting page commands into a node.
