# Usage Guide

Start with a `Renderer`, add nodes in reading order, and render. Use this guide for layout, page flow, and examples. For exact types and constructor signatures, see the [Reference](./reference.md#api-constructors). To choose an engine, see [jsPDF or Typst?](./engines.md).

## Install and build a document

Use Node.js 26 or newer or a browser with `Uint8Array.fromBase64()` support for decoding embedded assets.

| Import suffix   | What it provides                                                                                       |
| --------------- | ------------------------------------------------------------------------------------------------------ |
| No suffix       | Shared nodes, settings, types and `points()` without loading either renderer.                          |
| `/typst`        | Typst's `Renderer`, `RendererOptions`, `CustomNode`, `LayoutNode` and optional `init()`.               |
| `/typst-remote` | [Remote renderer and nodes](#render-typst-on-a-server) for a self-hosted Typst service (experimental). |
| `/jspdf`        | jsPDF's `Renderer`, `RendererOptions`, `CustomNode` and `LayoutNode`.                                  |
| `/typst-util`   | [Raw Typst compilation and Quill Delta conversion](#raw-typst-and-deltatotypst), without the node API. |

### Install for Typst

```sh
npm install @moritzloewenstein/pdf-lib
```

### Install for jsPDF

For pdf-lib 3.7, install jsPDF 6 and its peers. The `Svg` node works in Node.js and browsers.

```sh
npm install @moritzloewenstein/pdf-lib@^3.7.0 @moritzloewenstein/jspdf@^6.0.0 \
  @moritzloewenstein/svg-pdf@^0.2.0 \
  @depup/pdf-lib__standard-fonts@1.0.0-depup.0 fast-png@^8 fflate@^0.8.4 \
  modern-gif@^2.1.0 @nktkas/webp@^1 @stacksjs/ts-bmp@^0.1.1 @stacksjs/ts-webp@^0.1.7
```

For pdf-lib 3.6.0, pin `@moritzloewenstein/pdf-lib@3.6.0`, use `@moritzloewenstein/jspdf@^5.1.0` and omit `@moritzloewenstein/svg-pdf`. This version of jsPDF supports SVG only in browsers.

For pdf-lib 3.5.0, use upstream jsPDF instead:

```sh
npm install \
  @moritzloewenstein/pdf-lib@3.5.0 \
  jspdf@^4.2.1 \
  @depup/pdf-lib__standard-fonts@1.0.0-depup.0
```

Only pdf-lib 3.5.0 with upstream jsPDF needs this additional package for browser SVG rendering:

```sh
npm install svg2pdf.js@^2.9.0
```

### Build a document

```ts
import { H1, Paragraph, Text } from '@moritzloewenstein/pdf-lib';
import { Renderer } from '@moritzloewenstein/pdf-lib/typst';

const renderer = new Renderer({ title: 'Quarterly report', lang: 'en' });
renderer.add(new H1('Quarterly report'));
renderer.add(
	new Paragraph([
		{ text: 'Revenue increased ' },
		{ text: '12%', fontWeight: 'bold' },
	]),
);
renderer.setFooter(
	({ pageNumber, totalPages }) => new Text(`${pageNumber} / ${totalPages}`),
);

const { pdf, diagnostics } = await renderer.toArrayBuffer();
if (pdf === null) console.error(diagnostics.errors);
```

For jsPDF, change only the `Renderer` import to `@moritzloewenstein/pdf-lib/jspdf`. In browsers, provide the compiler's emitted WASM URL as `new Renderer({ wasmUrl })` when using Typst ([Vite example below](#raw-typst-and-deltatotypst)). The [Playground](./playground.html) combines the shared exports and selected engine in its `pdf` namespace.

### Warm up Typst before the first render

Typst loads on demand. Call `init()` at startup to move compiler initialization out of the first PDF request. In Node.js:

```ts
import { init, Renderer } from '@moritzloewenstein/pdf-lib/typst';

await init();
// Later, create a fresh renderer for each request.
const renderer = new Renderer();
```

In a browser, pass the [emitted WASM URL](#raw-typst-and-deltatotypst) to `await init({ wasmUrl })` before the first render. You can then use `new Renderer()` without repeating the URL. The first successful WASM load sets the URL for that module instance.

`init()` loads the default upright font, compiles a one-word PDF, and discards it. This shifts work to startup, so skip `init()` in scripts that render immediately.

Repeated calls share one promise, and you can retry after a failure. Other fonts and styles still load on demand. Warmup runs on the calling thread, so schedule it outside time-sensitive UI work.

### Reuse components

Each placement gets its own layout, so one paragraph can wrap at different widths in the same document. You can also render the same tree with both engines concurrently.

```ts
import { Column, Paragraph } from '@moritzloewenstein/pdf-lib';
import { Renderer as JsPDF } from '@moritzloewenstein/pdf-lib/jspdf';
import { Renderer as Typst } from '@moritzloewenstein/pdf-lib/typst';

const note = new Paragraph('All prices include tax and shipping.');
const section = new Column([new Column([note], { width: 100 }), note], {
	width: 300,
});
const a = new JsPDF().add(section);
const b = new Typst().add(section);
const results = await Promise.all([a.toUint8Array(), b.toUint8Array()]);
```

`Column`, `Row` and `Page` accept an optional array of children before their settings. On containers and renderers, use `add(node)`, `add(title, body)` or `add(...nodes)` for an array. Each call returns the container or renderer for chaining. Read `container.children.length` or `container.children.at(-1)` and use `removeLastNode()` to pop a child. TypeScript exposes children and node settings as readonly. Each render reads the current tree. A container cannot contain itself, even indirectly.

Use `await a.measure(note, { width: 100 })` to measure a separate placement before pagination. The optional `width` sets the available parent width. Import `MeasureOptions` and `Measurement` from the package root. Both engines return `width`, `height` and `totalHeight` (including vertical margins) in points. Typst uses the compiler to measure auto-sized text and estimates the height of containers with explicit page breaks.

Percentage widths resolve against the supplied parent width or, by default, the renderer's content width. An explicit page `size` takes precedence over the measurement width. `measure(page)` uses the page width minus horizontal margins and measures the height of the content, not the available sheet height. For example, an empty 300 × 500 pt page with 20 pt margins measures 260 × 0 pt. Measuring a page leaves the active sheet unchanged.

`Page` has no outer margins, so `measure(page).totalHeight` equals `height`. Set `margin` on the renderer for page edges, or `padding` on a `Page` for extra space inside that page.

Call `await renderer.addFont(source)` before measuring custom fonts. `measure()` rejects unknown fonts, invalid dimensions and invalid nesting. It leaves render diagnostics unchanged. A successful measurement does not guarantee that the content fits. For example, two children may each fit on a dedicated page but overflow it together. Render the document and check `diagnostics.errors` for overflow.

## Pages, decorations, and output

- **`Renderer`** starts with `size: 'a4'`, 36 pt margins on all sides, and a 12 pt base font size. Set `margin` for all sides, then override individual sides, for example `{ margin: '15mm', marginBottom: '20mm' }`. `pageWidth` and `pageHeight` describe the active sheet in points. `contentWidth` and `contentHeight` exclude margins and reserved decorations. Before layout, automatic decoration heights are estimates.
- **`size`** accepts `a3`, `a4`, `a5`, `b4`, `b5`, `jis-b4`, `jis-b5`, `letter`, `legal`, and `ledger`, optionally paired with `portrait` or `landscape` (for example, `'letter landscape'`). Orientation keywords alone use A4. Use `'100mm 150mm'` or `['100mm', '150mm']` for custom width and height, or one length for a square. Numbers are points; dimensions must be positive and no larger than 14,400 pt.
- **`setHeader(nodeOrFactory, { height, marginBottom })`** and **`setFooter(nodeOrFactory, { height, marginTop })`** reserve a 12 pt gap by default. Both factories receive `{ pageNumber, totalPages }`. Omit `height` to measure each decoration. Pages with the same dimensions share the tallest header and the tallest footer. If either differs from the estimate, the renderer recalculates page breaks and page numbers, so factories may run more than once. An explicit `height` stays fixed and reports `vertical-overflow` if the decoration does not fit. Repeating headers and footers can link to destinations with `href`, but defining an `id` inside them produces `invalid-reference`.
- **`Page`** occupies one dedicated sheet and must be top-level. It arranges children like a column, with `gap` (or `rowGap`), `alignItems` and `justifyContent`. `add(page)` and `addPage(page)` both use `page.settings.size` or inherit the renderer's size. `addPage(page, { size })` overrides that size for one placement. Ordinary flow always resumes on a new sheet using the renderer's size, so `Page` has no `breakAfter` option.
- **`addPage(() => node, { size })`** runs the factory with the selected page dimensions active. Set the size on `addPage()` because the factory cannot change it after layout starts. For example, `renderer.addPage(() => new Text('Plan', { width: renderer.contentWidth }), { size: 'a3 landscape' })`.
- **`PageBreak`** starts a new page in the running flow. The default `skipIfEmpty: true` collapses weak breaks and avoids leading and trailing blank pages. Pass `false` for a strong break that preserves the empty page boundary. Breaks are only valid in document flow or in a chain of variable-height, breakable `Column` nodes—not inside rows, explicit pages, or decorations.
- **`setEndOfDocument(node)`** sets a separate closing node. Set backgrounds and borders directly on that node. Use a `Column` around the content for a full-width closing box.
- **`toUint8Array()`** and **`toArrayBuffer()`** return `{ pdf, totalPages, diagnostics, metrics }` in Node.js and browsers. `totalPages` counts physical pages in the exported PDF. Pass the `Uint8Array` directly to Node's `writeFile()`. In browsers, either format works with `new Blob([pdf], { type: 'application/pdf' })`. On failure, `pdf` and `totalPages` are both `null`. Warnings are nonfatal. Each diagnostic has a `code`, `message`, and, where available, a node `path`. Some invalid inputs, such as negative margins, throw during construction instead.

Use one renderer per document. Each jsPDF render rebuilds the pages, so put custom drawing in a [custom layout](./engines.md#custom-nodes) to run it on every render.

### Inline page numbers

Use `Ref.page()` and `Ref.pages()` in headers and footers. They count physical pages from 1 across page sizes. By default, the current number has as many digits as the total: `1 / 5`, `01 / 10`, `001 / 100`. Pass `Ref.page({ minDigits: 1 })` to disable padding or `Ref.page({ minDigits: 3 })` for at least three digits. `minDigits` accepts integers from 1 to 21. Longer numbers are never truncated.

```ts
import { Ref, Paragraph, Text } from '@moritzloewenstein/pdf-lib';

renderer.setHeader(
	new Paragraph([
		{ text: 'Page ' },
		{ text: Ref.page({ minDigits: 1 }), fontWeight: 'bold' },
		{ text: ' of ' },
		{ text: Ref.pages() },
	]),
);
renderer.setFooter(
	new Text([Ref.page(), ' / ', Ref.pages()], {
		width: '100%',
		textAlign: 'right',
	}),
);
```

Reserve enough width for the complete label on one line. In a row, give `Text` an explicit width so Typst can resolve the numbers during layout without a separate pagination query. Keep a factory when the layout itself changes by page. `Ref.page()` and `Ref.pages()` in body nodes produce `invalid-nesting`.

### Inline cross-references

Pass a single reference directly to `Text` with its usual settings, for example `new Text(Ref.titleLink('#intro'), { fontWeight: 'bold', width: '100%' })`. Use an array to combine references with other text.

Use `Ref.title('#intro')` for a heading's title and `Ref.page('#intro')` for the physical page where a node with `id: 'intro'` starts. Both insert plain text. Use `Ref.titleLink('#intro')` or `Ref.pageLink('#intro')` to make that value clickable. All four work in the body, headers and footers, even when the destination appears later. Both page variants accept the same `minDigits` option as the current page.

```ts
import { H1, Paragraph, Ref, Text } from '@moritzloewenstein/pdf-lib';

renderer.add(
	new Text(['See ', Ref.titleLink('#intro'), ' on page ', Ref.page('#intro')]),
	new H1('Introduction', { id: 'intro' }),
	new Paragraph([
		{ text: 'Back to page ' },
		{ text: Ref.pageLink('#intro', { minDigits: 1 }), fontWeight: 'bold' },
	]),
);
```

`Text` and `Paragraph` can wrap a title across lines. With `Ref.titleLink()`, every line of the title stays clickable. Labels with only page numbers and literal text still need to fit on one line. Missing destinations and titles on non-headings produce `invalid-reference`. Use `Link` for custom labels. Quill Delta does not accept references as embeds.

### Custom downloads

Both engines accept a top-level `fetch` function for HTTP(S) images, SVGs and custom fonts. It receives the original URL string, including relative paths on HTTP(S) pages, and returns a `Promise<Response>`. By default the renderer uses `globalThis.fetch`.

```ts
const renderer = new Renderer({
	fetch: (url, init) =>
		fetch(url, { ...init, signal: AbortSignal.timeout(10_000) }),
});
await renderer.addFont('https://example.org/regular.ttf');
```

The hook skips local files, data and blob URLs, bundled fonts and the Typst runtime. The renderer adds no concurrency limit. If you attach credentials, restrict them to trusted origins.

Each renderer shares in-flight and completed image and font downloads for the same URL string, even across different `fontFamily` aliases. A failed request or invalid font metadata allows a retry. Use a new URL or renderer to refresh a cached resource. `measure()` skips fixed-size artwork but may need the source for intrinsic dimensions.

Overlapping output calls on the same renderer share the pending render. Calling `toArrayBuffer()` after awaiting `toUint8Array()` starts a new render, runs factories again and reuses cached resources. To get both formats from one render, use `pdf.buffer` on the returned `Uint8Array` after checking for `null`.

### Render metrics and diagnostics

`metrics.durationMs` measures elapsed time through PDF export, excluding earlier `addFont()` and `measure()` calls. It splits into `layoutMs` (preparation, downloads, layout, retries and other work outside serialization) and `exportMs` (writing PDF bytes, zero if export never started). The timings below overlap these phases.

- `renderPasses` counts document layout attempts, including failed attempts. Each entry in `passes` records `durationMs` and the `reasons` for another attempt. A stable pass has no reasons. `header-height` and `footer-height` identify the physical `pageNumber` that set a new maximum for its page size, with `previousHeight` and `requiredHeight` in points. `decoration-sample` identifies the `header` or `footer` whose initial estimate the renderer discarded. `link-label` identifies the `href` of an automatically sized link whose measured text dimensions changed.
- `downloadCount` counts HTTP(S) requests the renderer starts for images and fonts, including failed attempts. Renderer cache hits, local files, inline data, blob URLs and the Typst runtime don't count. Sibling images can load in parallel, but rendering waits for required assets. `downloadMs` measures time with at least one request active, including reading response bodies. Two simultaneous 100 ms requests count as 100 ms.
- Typst reports `typstCompilerCalls`, `typstCompilerMs` (compilation and queries) and `typstExportMs` (the same as `exportMs`). A flowing document with dynamic headers or footers can require a pagination query before export. The same renderer reuses the last page sizes when the generated body, compiler and assets are unchanged. It still runs the factories. Direct font measurements and Typst's internal layout iterations don't count as separate calls.

Check `diagnostics.warnings` even when the PDF succeeds. Typst reports native warnings as `typst-warning` and errors as `typst-error`, retaining specific codes for recognized reference and overflow errors. When available, `source` gives the generated Typst file and one-based positions. `path` refers to the authored layout tree. `hints` and `trace` provide additional messages and optional source locations. Successful measurement queries don't contribute warnings to the exported document.

## Contents and internal links

Use `id` on the destination and `href: '#id'` on a box or a rich text run. IDs must be unique, nonempty and free of whitespace. `Link` accepts a string for internal and external links. For internal links it also accepts a factory returning a single line of text. The factory receives the original `href`, the heading `title` if available, the destination's physical `pageNumber` and the document's `totalPages`. A split destination points to its first fragment.

Omit `width` or use `'fit-content'` to measure the factory's text. The initial call uses `pageNumber: 1` and `totalPages: 1`. A forward heading's `title` may still be undefined. The renderer repeats layout only if the resolved label changes the measured width or height. For example, `Page 1` can become `Page 9` in one pass when the font uses equal-width digits. Typst batches all changed labels into one measurement query per pass. Keep factories deterministic: the renderer reports an error if layout hasn't stabilized after ten passes.

Set an explicit `width` to reserve space without calling the factory for an estimate. After pagination, the renderer checks the resolved label against the inner width. If it doesn't fit, rendering reports `horizontal-overflow` without retrying. For `writingMode: 'sideways-lr'`, the label runs vertically, so exceeding the inner height produces `vertical-overflow`.

```ts
import {
	H1,
	H2,
	Link,
	PageBreak,
	TableOfContents,
	Text,
} from '@moritzloewenstein/pdf-lib';
import { Renderer } from '@moritzloewenstein/pdf-lib/typst';

const renderer = new Renderer();
renderer.setHeader(
	({ pageNumber, totalPages }) => new Text(`${pageNumber} / ${totalPages}`),
);
renderer.add(
	new H1('Contents', { id: null, breakAfter: 'avoid' }),
	new TableOfContents({ id: 'contents', depth: 2 }),
	new PageBreak(),
	new H1('Getting started'),
	new Link('Website', { href: 'https://example.com' }),
	new Link(
		({ title, pageNumber }) => `${title ?? 'Setup'} (p. ${pageNumber})`,
		{
			href: '#setup',
		},
	),
	new PageBreak(),
	new H2('Installation', { id: 'setup' }),
	new Text('Back to the first chapter', { href: '#getting-started' }),
	new Text('Back to contents', { href: '#contents' }),
);
const { pdf, diagnostics } = await renderer.toArrayBuffer();
```

Put `TableOfContents` in the document flow so it can span pages. Add a separate heading with `id: null` to keep it out of the list. The default factory keeps each title and page number together, with `gridTemplateColumns: ['1fr', 40]` and `rowGap: 4`. Widen the second column if the page number produces `horizontal-overflow`. Add a `PageBreak` after the contents if the next chapter should start on a new page.

An automatic contents list collects body headings, including Quill headings, in reading order. `depth` filters the list, defaulting to all six levels. Use `new H2('Aside', { id: null })` to skip a heading without assigning a slug. An omitted or `undefined` ID generates a slug only with an automatic contents list. Slugs keep Unicode letters and digits, lowercase the title and replace punctuation or whitespace with hyphens. Repeated headings get `-2`, `-3`, etc. Explicit IDs take priority even when declared later. Duplicate explicit IDs or missing targets produce `invalid-reference`.

Headings before the list count. Headings inside a contents grid, in repeating decorations or in `setEndOfDocument()` do not. A closing node can still define an explicit destination. Keep contents factories deterministic: they can run again if a grid or cell ID conflicts with a generated slug.

To choose labels and order yourself, pass an array as the first argument: `new TableOfContents([{ title: 'Install', href: '#setup' }], { rowGap: 6 })`. Manual lists do not generate IDs. Give each destination an explicit ID unless an automatic list already generates one. An omitted `level` defaults to 1.

For a custom layout, return a `Grid` with one row per entry. Typst tags the contents as `TOC` and each row as `TOCI`. A `Table` would tell screen readers to expect tabular data, so the factory rejects it. The factory receives all entries before pagination. Use a `Link` factory for page numbers, which become available after pagination.

```ts
import {
	Cell,
	Grid,
	Link,
	TableOfContents,
	type TableOfContentsFactory,
} from '@moritzloewenstein/pdf-lib';

const factory: TableOfContentsFactory = ({ entries }) => {
	const chapters = entries.filter(({ level }) => level <= 2);
	if (!chapters.length) return null;
	return new Grid(
		chapters.flatMap(({ title, href, level }) => [
			new Cell(new Link(title, { href, paddingLeft: (level - 1) * 12 })),
			new Cell(
				new Link(({ pageNumber }) => `p. ${pageNumber}`, {
					href,
					width: '100%',
					textAlign: 'right',
				}),
			),
		]),
		{ gridTemplateColumns: ['1fr', 56], cell: { borderWidth: 0 }, rowGap: 6 },
	);
};

const automatic = new TableOfContents(factory);
const manual = new TableOfContents(
	[{ title: 'Install', href: '#setup' }],
	factory,
);
```

Only the automatic default layout accepts `depth`, for example `new TableOfContents({ depth: 2, rowGap: 6 })`. Custom factories control filtering and set `id`, spacing and columns on the returned `Grid`. If the source is empty, the renderer skips the factory. Return `null` to omit the list after filtering.

## Common box settings

**Lengths.** Numeric inputs, layout measurements and drawing coordinates use PDF points (72 pt per inch). `Length` also accepts `pt`, `px`, `mm`, `cm`, `in`, `pc`, and `q`; `1px` is 0.75 pt. For calculations, import `points` from `@moritzloewenstein/pdf-lib`, for example `renderer.contentWidth - points('10mm')`. `lineHeight` is a unitless multiplier.

**Width.** `Node`, `Row`, `Column`, `Paragraph`, lists and `Delta` fill the available width by default (`'auto'`). In a row, these children share the space left after fixed items and gaps. `Text` and headings default to `'fit-content'`. Use `width: '100%'` to fill a track or `maxWidth: '50%'` to cap an item. Both percentages refer to the parent's inner width before gaps, or the page's content width at the top level. `Page` dimensions and box heights still use absolute lengths.

**Size and spacing.** `width` and `height` include padding and borders, not margins. `maxWidth` defaults to the active page's `contentWidth`. An explicit cap replaces that default but does not allow overflow of a parent. Side-specific padding overrides `padding`; otherwise it is zero. In a vertical flow, adjacent margins use the larger value instead of adding together, and margins disappear at page boundaries. Zero-height body nodes are skipped with a warning; use `minHeight` or padding to reserve space intentionally.

**Paint and links.** Set `backgroundColor` and `border`, for example `'2pt solid #555'`. `borderWidth`, `borderColor` and `borderStyle` override the shorthand. Per-side settings apply last, for example `borderBottom: 'none'`. A solid border defaults to 1 pt black. `borderRadius` rounds the background and border without clipping content; corner-specific values take precedence. Use `href` for local fragments or absolute URLs. On a node, the link covers the entire box, including padding and borders but excluding margins. On a rich text run, only the linked text is clickable. Quill Delta operations use `attributes.link`. External URLs are checked for syntax, not vetted by scheme; apply an allowlist if accepting untrusted targets.

**Colors.** Use `#RGB`, `#RGBA`, `#RRGGBB`, `#RRGGBBAA` or a readonly RGB/RGBA tuple. RGB channels range from 0 to 255. Tuple alpha accepts opacity from 0 to 1 or a byte above 1 through 255. Short hex doubles each digit: `'#3698'` means `'#33669988'`, including in `border: '1pt solid #3698'`. The border shorthand accepts hex colors only.

**Shorthands.** Use one length for a uniform value, or a space-separated string or readonly array for the combinations below. Numbers in arrays are points. Strings require units except for `'0'`. Write the unit directly after the number (`'4pt'`, not `'4 pt'`). Individual sides, corners and axes override the shorthand.

| Setting                                            | Order                                                     | String            | Array              |
| -------------------------------------------------- | --------------------------------------------------------- | ----------------- | ------------------ |
| `padding`                                          | Vertical, horizontal                                      | `'4pt 8pt'`       | `[4, 8]`           |
| `padding`                                          | Top, right, bottom, left                                  | `'0 8pt 4pt 2mm'` | `[0, 8, 4, '2mm']` |
| `borderRadius`                                     | Top left and bottom right, then top right and bottom left | `'8pt 0'`         | `[8, 0]`           |
| `borderRadius`                                     | Clockwise from top left                                   | `'8pt 4pt 0 2pt'` | `[8, 4, 0, 2]`     |
| `gap` on `Row`, `Grid`, `Table`, `TableOfContents` | Row gap, column gap                                       | `'4pt 12pt'`      | `[4, 12]`          |
| `margin` on `Renderer` and `Delta.image`           | Vertical, horizontal                                      | `'8pt 12pt'`      | `[8, 12]`          |
| `margin` on `Renderer` and `Delta.image`           | Top, right, bottom, left                                  | `'4pt 8pt 0 2mm'` | `[4, 8, 0, '2mm']` |

Three-value shorthands are unsupported. Cell padding follows the same rules. `Column`, `Page` and lists take a single `gap` length. Embedded Delta images default to 4 pt above, 1 pt below and zero on both sides. Set `image: { margin: 0 }` to remove that spacing. The `Delta` container itself and standalone `Image` and `Svg` nodes only have vertical margins.

**Page flow.** `Row`, `Column`, and horizontal `Text` default to `breakInside: 'auto'`. A `Row` starts in the remaining space when its content can split, even if the whole row would fit on the next page. Wrapped rows can break between tracks or within a track. Use `'avoid'` to keep a box and its descendants together. Fixed-height boxes and rotated text stay intact. Use `breakAfter: 'avoid'` to keep a node with the next one when possible, or `'auto'` to allow a break. These settings do not implement full CSS fragmentation or widow/orphan control. If a box still cannot fit on a fresh page or overflows its parent, rendering reports an error rather than silently shrinking it.

**Vertical space.** `fillLastPage` lets the final body node expand into the remaining page body. To pin a footer inside a card, set `marginTop: 'auto'` on its last child. Auto margins share any space left after flexible children grow.

### Background images

Use a raster `Image` source directly, without CSS `url()`. The image paints over `backgroundColor` and behind the border and content. It never sets the size of a box. If a box splits across pages, each fragment gets its own background.

```ts
const cover = new Column({
	height: 160,
	padding: 16,
	borderRadius: 12,
	backgroundImage: 'coast.jpg',
	backgroundSize: 'cover',
	backgroundPosition: 'center bottom',
	backgroundRepeat: 'no-repeat',
});
```

- `backgroundSize` defaults to `'auto'` (one point per image pixel). `'cover'` fills the box and crops excess; `'contain'` fits the whole image. One length or percentage sets the width. A pair such as `'50% auto'` or `[80, 40]` sets width and height. `auto` preserves the aspect ratio when the other dimension is specified.
- `backgroundPosition` defaults to `'0% 0%'`. Use keywords, lengths or percentages, for example `'top right'`, `'25% 75%'` or `[12, '5mm']`. One value centers the other axis. `backgroundPositionX` and `backgroundPositionY` override their respective axes. Percentages align corresponding points of the image and the box, even when cropping.
- `backgroundRepeat` defaults to `'repeat'`. Choose `'repeat-x'`, `'repeat-y'` or `'no-repeat'` to limit tiling. Use `'no-repeat'` to show the background color around a contained image.

The positioning area includes padding and excludes borders. The outer border, including rounded corners, clips the image. On a `Renderer` the positioning area is the whole page. Pages use the same defaults as boxes. To stretch an image to the page as in 3.5, set `backgroundSize: '100% 100%'` and `backgroundRepeat: 'no-repeat'`.

For remote Typst rendering, update the worker alongside the client. The worker measures each background asset once when needed, including saved files and delegated URLs. The client does not need to probe those images.

## Choose a node

### Layout: Row, Column, Grid, and Table

Use `Column` for vertical flow and `Row` for side-by-side boxes.

**Fit the content.** Set `width: 'fit-content'` on a `Column` to fit its widest child or on a `Row` to fit its widest line, including gaps. Both include padding and borders and respect `maxWidth`. Children that fill or depend on the parent's width (including growing row items and percentage widths) keep the available width as their reference. Use intrinsic or fixed widths for a compact badge:

```ts
new Row([new Text('Gate'), new Text('A12', { fontWeight: 'bold' })], {
	width: 'fit-content',
	padding: 6,
	gap: 4,
	backgroundColor: '#eef2fc',
});
```

**Flexible sizes.** Use `flex: 1` for equal shares or give a child `flex: 2` for twice the share. This example reserves 80 pt for a badge and two 12 pt gaps, then divides the remaining 396 pt into 132 pt and 264 pt:

```ts
new Row(
	[
		new Text('Name', { flex: 1 }),
		new Text('Description', { flex: 2 }),
		new Text('In stock', { width: 80 }),
	],
	{ width: 500, gap: 12 },
);
```

`flex` sets a growth weight and a zero starting size. `flexGrow` and `flexBasis` override those values individually. With `flexGrow` alone a row uses the child's explicit length or percentage width as its basis. `maxWidth` caps growth. With `flexWrap: 'wrap'`, each line forms from the starting sizes and gaps, then distributes space independently. Give cards a nonzero `flexBasis` to make them wrap. Children never shrink to fit; an overfull line with the default `'nowrap'` fails.

A percentage `flexBasis` uses the row's inner width or the column's fixed inner height. Without a fixed column height, the percentage adds no minimum. Two `50%` items plus a gap exceed one row; use `flex: 1` on both to split the space after gaps.

In a `Column`, a positive `flexBasis` replaces `height` as the starting size. Children keep at least their content height and basis. A fixed height, `minHeight` or a taller sibling in a stretching row can give the column extra height to distribute. A content-sized column doesn't expand to fill the page. Oversized, breakable content flows onto the next page.

Use `new Node({ flex: 1 })` for a spacer that can collapse to zero. If a row leaves no width for a flexible text, image or container, rendering fails with `horizontal-overflow`.

**Alignment.** `justifyContent` positions children along the direction of flow. Choose `'start'` (column default), `'center'`, `'end'` or `'space-between'` (row default). `alignItems` works across the flow: `'start'` (column default), `'center'`, `'end'` or `'stretch'` (row default). Override it per child with `alignSelf`; `'auto'` inherits the container setting. Set both axes to `'center'` to center a logo in a box without calculating padding.

On `Column` and `Page`, use either `gap` or `rowGap` for vertical spacing. Setting both throws an error. In a `Column`, the gap adds to the larger of the two adjoining margins. Gaps do not add space at page boundaries. On `Row`, `Grid`, `Table` and `TableOfContents`, `columnGap` and `rowGap` override the corresponding axis of `gap`.

Use `Grid` for visual layout and `Table` for data. Both take a flat array of `Cell` values in left-to-right row order. In Typst, `Table` tags header and data cells and associates each data cell with its column headers, even when the cell contains a layout node. `Grid` does not add table tags.

`gridTemplateColumns` defines the tracks: give absolute lengths or positive `fr` weights totaling at least `1fr`. Optional `gridTemplateRows` specifies a fixed length or `'auto'` for each row. Both accept arrays or space-separated strings, for example `['1fr', 80]` or `'1fr 80pt'`, and `[24, 'auto']` or `'24pt auto'`. Use `colSpan` to occupy adjacent columns in one row. Supply complete rows, with empty cells if necessary.

`Cell` accepts rich text or a layout node. For example, `new Cell(new Column([new Text('Total'), new Text('42')]), { colSpan: 2 })` stacks two labels across two tracks. The node gets the span's width including internal gaps, minus cell padding and borders. `Page` and `PageBreak` cannot appear inside a cell.

Box padding on the `Grid` or `Table` surrounds the tracks. For padding **inside cells**, the per-cell option wins over the node's `cell` default, then the renderer's `gridCell` or `tableCell` default, then 4 pt. Within any one object a side-specific value wins over `padding`.

Set `cell: { borderWidth: 0 }` to remove cell borders. The width applies to every cell and defaults to 0.5 pt on `Grid` and `Table`, or 0 on the built-in `TableOfContents` grid. Individual cells and renderer defaults cannot override it. `emptyCells: 'hide'` suppresses empty-cell borders and backgrounds without changing layout. Only `Table` accepts `headerRows` for repeated column headers. Rows stay intact; a row and any repeated headers must fit on a fresh page.

`Grid` and `Table` paint their background behind the tracks, including gaps and outer padding, on each page. A `Cell` paints over it across the full row height and any spanned columns. Cell background properties follow the same precedence as cell padding. For example, set `cell: { backgroundColor: '#eef2fc' }` on a table and `backgroundColor: null` on one cell to reveal the table background there. Repeated headers keep their cell backgrounds.

Fixed columns do not shrink to fit `width` or `maxWidth`. Use `fr` to share the space left after fixed columns, padding and gaps. `alignItems` positions content vertically (`'start'`, `'center'` or `'end'`). For example:

```ts
renderer.add(
	new Table(
		[
			new Cell('Region'),
			new Cell('Total'),
			new Cell('North'),
			new Cell(new Text('42', { width: '100%', textAlign: 'right' })),
		],
		{ headerRows: 1, gridTemplateColumns: ['1fr', 80] },
	),
);
```

### Text, headings, paragraphs, and lists

For plain `Text` and headings, `textOverflow` controls how to cut off content. It does not change wrapping or set a line limit.

```ts
new Text(description, { height: 42, fontSize: 10, textOverflow: 'ellipsis' });
new Text(title, { lineClamp: 2 });
new Text(summary, { lineClamp: 3, textOverflow: 'clip' });
new Text(code, { width: 90, whiteSpace: 'nowrap', textOverflow: 'clip' });
new Text('Quarterly report', {
	textTransform: 'uppercase',
	letterSpacing: '0.5pt',
});
```

With the default line height, the first example fits three complete lines. Padding and borders reduce the available height. `lineClamp` limits the number of lines without reserving space for missing lines. When both limits apply, the smaller one wins. `lineClamp` adds `…` only when it omits text. Use `textOverflow: 'clip'` to suppress the marker. Both engines reserve space for `…` inside the line and can show part of the next word before it. If even `…` is too wide, the line stays empty.

`whiteSpace: 'nowrap'` keeps explicit line breaks but prevents automatic wrapping. Without `textOverflow`, a line that is too wide produces a layout error. `textTransform` accepts `'none'`, `'uppercase'`, `'lowercase'` and `'capitalize'`. The renderer applies it before measuring. `letterSpacing` accepts positive and negative lengths.

**Differences from browser CSS.** CSS `text-overflow` marks overflow along a line, so `overflow: hidden` and a fixed height alone won't add `…` to a wrapped paragraph. In a PDF, `textOverflow: 'ellipsis'` also marks vertical truncation.

CSS `white-space: normal` and `nowrap` collapse ordinary newlines in Latin text. Both PDF modes keep them. PDF `letterSpacing` adds space between letters only, so a three-letter label has two gaps. Chromium also includes trailing spacing in the measured width. Use absolute lengths here, not CSS-relative units like `em`.

`lineHeight` defaults to `1.4` and must be a finite number of at least `1`. Set `new Renderer({ lineHeight: 1.6 })` for text, headings, rich text, lists and cells, or override it on a node. With `textBox: 'normal'` (the default), `new Text('First\nSecond', { fontSize: 10, lineHeight: 2 })` has two 20 pt lines and a total height of 40 pt before padding. Like CSS, the renderer splits the difference between the requested line height and the font's natural height evenly above and below the text. Tight lines can overlap, especially with accents or descenders.

For a label with equal padding above the capitals and below the baseline, use `new Text('PAID', { textBox: 'trim-both cap alphabetic', padding: 6 })`. Set `textBox` on the renderer for all `Text` nodes and headings, or use `'normal'` on a node to restore the default. This setting does not apply to rich text or Delta.

`textBox` is shorthand for two settings. For example, `{ textBoxTrim: 'trim-both', textBoxEdge: 'cap alphabetic' }` gives the same result as `{ textBox: 'trim-both cap alphabetic' }`.

- `textBoxTrim` selects the first line's top (`trim-start`), the last line's bottom (`trim-end`), both (`trim-both`) or neither (`none`, the default).
- `textBoxEdge` pairs a top metric (`text`, `cap`, or `ex` for ascender, capital height, or x-height) with a bottom metric (`text` or `alphabetic` for descender or baseline). `auto` (the default), `text` and `text text` all use the ascender and descender. Setting the edge alone does not enable trimming.

A node can override either renderer setting independently. A shorthand resets both settings: `normal` means `none` and `auto`, `cap alphabetic` implies `trim-both`, and `trim-start` alone uses `auto`. Explicit longhands on the same object take precedence regardless of property order. Wrapped lines keep their baseline spacing. Accents and descenders can extend into the padding. Leave room for them.

If a custom font lacks a capital height or x-height, the renderer uses the font’s ascender for that edge. In those fonts, `cap` or `ex` can leave more space above the letters than you expect.

Inline `Ref.titleLink()` and `Ref.pageLink()` links stay inside the trimmed text box. A title that wraps stays clickable on each line. Use `href` on the node instead to link the whole box, including padding and borders.

[Compare line heights and all 32 trim and edge combinations in the Playground](./playground.html?example=line-height) or [check CSS support by node](./web-support.md#text-box).

Set `paragraph` on the renderer to give standalone `Paragraph` nodes and ordinary paragraphs in `Delta` the same default margins. Both margins default to zero. Override either edge independently, including with `0`:

```ts
const renderer = new Renderer({ paragraph: { marginTop: 4, marginBottom: 8 } });
renderer.add(
	new Paragraph('Opening', { marginBottom: 0 }),
	new Delta([{ insert: 'First\nSecond\n' }], { paragraph: { marginTop: 6 } }),
);
```

Adjacent paragraphs and headings use the larger of the preceding bottom margin and the following top margin. In this example the two Delta paragraphs have 8 pt of extra space between them. A blank line adds one full line advance. Margins disappear at page breaks. Lists keep their own `gap`. A newline inside a standalone `Paragraph` becomes a space.

- **`Text`** uses `textAlign` along the reading direction and `alignContent` across it. With `writingMode: 'horizontal-tb'` (default), `'start'`, `'center'` and `'end'` place text at the top, center and bottom. With `'sideways-lr'`, text reads bottom to top and the same values mean left, center and right. `alignContent` defaults to `'start'` for horizontal text and `'center'` for rotated text.
- **[`H1`–`H6`](./reference.md#h1-h6)** set their own level. For a dynamic level, use `new Text(title, { headingLevel: level })`. Headings default to bold, `breakAfter: 'avoid'` and `breakInside: 'avoid'`. Set defaults per level with `new Renderer({ headings })`, then override individual options on each node.
- **`Paragraph`** accepts a string or an array of [styled runs](./reference.md#richtextrun). **`OrderedList` and `UnorderedList`** accept an array of these values and [nested lists](#nested-lists).
- **`Delta`** accepts insert-only Quill content as `{ ops: [...] }` or an array of operations. It supports paragraphs, headings, lists, links, and image embeds. Both backends and `deltaToTypst()` ignore Quill `font` and `size` attributes, including those on terminating newlines. Set `fontFamily` and `fontSize` on the node or converter; heading styles and glyph fallback still apply. `headingStartLevel` sets the output level for Quill H1, shifts the remaining levels, and caps them at H6. `image` settings control embed margins and size caps.

Set `fontFamily` and `color` on text nodes. The Source Sans 3 presets are `'latin-greek'` (default), `'latin-cyrillic'` and `'full'` (all glyphs in the upstream font, not all of Unicode). To skip bundled fonts entirely, set `fontPreset: 'none'` and register the [faces you use](./engines.md) before measuring or rendering:

```ts
const renderer = new Renderer({ fontPreset: 'none' });
await renderer.addFont('/fonts/Inter-Regular.ttf');
await renderer.addFont('/fonts/Inter-Bold.ttf');
renderer.add(new H1('Report'), new Paragraph('Monthly totals'));
```

`Paragraph`, lists, and `Delta` preserve explicit indentation and expand each tab to four spaces. Automatic line breaks skip separating spaces. If a word or URL cannot fit on a line, the renderer can break it between grapheme clusters. The two engines may choose different break points. A single line can remain at the bottom or top of a page.

`Paragraph`, lists, and `Delta` can detect bare HTTP(S) URLs within a run: use `autoLinkBehavior: 'linkUnstyled'` (default), `'link'` (styled), or `'none'`. This does not change explicit links or apply to `Text`. Explicit links default to blue (`#1a0dab`) and underlined, including in `deltaToTypst()`.

Combine `fontWeight: 'normal' | 'bold'` and `fontStyle: 'normal' | 'italic'` on `Text`, headings and rich text runs. For a run, use `textDecorationLine: 'underline'`, `'line-through'`, `'underline line-through'` or `'none'`. Set `linkStyle: { color: '#286', textDecorationLine: 'none' }` on a paragraph, list or Delta to style links. Explicit run settings override link defaults. `textDecorationThickness` controls both lines.

Heading sizes scale from H1 to H6 by 1.6, 1.4, 1.25, 1.15, 1.05 and 1 times the base size. Omit `fontSize` to use the default. An explicit size must be finite and positive. Top and bottom margins default to 0.6 and 0.3 times the heading size. For example, `headings: { 2: { fontSize: 18, fontWeight: 'normal', marginTop: 0 } }` styles H2 and level-two Quill headings. With `headingStartLevel: 4`, Quill H1 uses H4 styles, H2 uses H5, and H3–H6 use H6.

Use `textAlign: 'left' | 'center' | 'right' | 'justify'` on `Text`, headings, `Paragraph`, both list types and `Delta`. For example, `new Paragraph('Total due', { width: '100%', textAlign: 'right' })` aligns each line to the right edge. List markers stay in their own column. The text aligns within the remaining width, and nested lists inherit the alignment unless they override it.

Set `lang` on the renderer for [dictionary hyphenation](./engines.md) with any alignment, or override it for one passage, e.g. `new Paragraph('Colour catalogue', { lang: 'en-GB' })`.

`Paragraph`, lists and `Delta` copy their text runs, list entries and operations at construction. Editing the source arrays later does not change the PDF. Read the snapshots from `paragraph.content`, `list.items` or `delta.operations`. Nested lists keep their node identity. `Delta` accepts a readonly array of operations or an object with a readonly `ops` array.

### Nested lists

For a flat list, use `new UnorderedList(['Paper', 'Ink'])`. To nest a list, put it immediately after its parent item. In this example, “Print” is step 2 and “Black” is item 1 under “Ink”.

```ts
new OrderedList([
	'Prepare materials',
	new UnorderedList(
		[
			'Paper',
			[{ text: 'Ink', fontWeight: 'bold' }],
			new OrderedList(['Black', 'Blue']),
		],
		{ fontSize: 10, color: '#64748b', gap: 2, paddingLeft: '3mm' },
	),
	'Print',
]);
```

Consecutive sublists share the preceding item. Each ordered list starts at 1 and continues across page breaks. Starting with a sublist throws a `TypeError` because it has no parent. [`ListItem`](./reference.md#listitem) is a TypeScript type only.

Set `paddingLeft` (space before markers) and `gap` (extra space between siblings) directly on a list. Set defaults by list type on the renderer or `Delta`, e.g. `orderedList: { paddingLeft: '3mm', gap: 2 }`. On a list, `paddingLeft` overrides `padding`, which overrides the renderer default. Use `paddingLeft: 0` to remove the inset.

Nested lists inherit `gap`, typography, language and links. Each level resolves its own left padding relative to the parent item's text. Set width and borders on the outer list. On `Delta`, `paddingLeft` insets the entire block, while `orderedList.paddingLeft` and `unorderedList.paddingLeft` add space only inside their respective lists.

List padding and gaps must be finite and nonnegative. Invalid renderer defaults throw at construction. Invalid node settings produce `invalid-geometry` when rendering. If a marker leaves too little room for the text, rendering reports `horizontal-overflow`. Reduce the padding or widen the list.

### Images and vector SVG

Use `Image` for raster assets and `Svg` for vector assets. By default the viewport is 100 × 100 pt; use `'auto'` for a dimension to preserve the intrinsic aspect ratio. With an explicit `maxWidth` or `maxHeight`, an omitted dimension defaults to `'auto'`. Bounds scale down, not up. For an SVG, inline XML is accepted; auto sizing needs usable intrinsic dimensions or a `viewBox`. Pass `alt` to describe the image in Typst's PDF structure without a visible caption. Check [engine differences](./engines.md) for source formats, SVG runtime requirements, and tagging.

`objectFit` controls the artwork inside the box, after padding and borders. `'fill'` stretches it to both dimensions. `'contain'` shows the whole image, while `'cover'` fills the box and crops any overflow. Both preserve proportions. `'none'` keeps the intrinsic size and clips overflow. `'scale-down'` works like `'contain'` but never enlarges the image.

`objectPosition` defaults to `'center'`. Use a side (`'top'`), a corner (`'bottom right'` or `'right bottom'`), or percentages (`'25% 75%'` aligns that point of the image with the same point in the box). A single percentage sets horizontal alignment and centers vertically.

```ts
new Image(photo, {
	width: 160,
	height: 90,
	objectFit: 'cover',
	objectPosition: '50% 25%',
});
new Svg(logo, {
	width: 60,
	flexGrow: 1,
	maxHeight: 36,
	objectPosition: 'left',
});
```

Flex images default to `'contain'`. In a row, the logo above starts at 60 pt and shares the remaining space. Its box keeps the allocated width even when `maxHeight` limits the artwork. Without flex or an explicit fit, raster images stretch and SVGs retain their native viewport behavior.

## Render Typst on a server

Use the experimental `/typst-remote` import when you want Typst output without loading WASM or bundled fonts on the client. [Run the render service](https://github.com/MoritzLoewenstein/pdf-lib/tree/main/server#run-with-docker-compose) and create an API key in its dashboard. Keep private keys on your backend. Anyone who can read a browser key can use its quota and saved files.

Import **all nodes and the renderer** from `/typst-remote`, including nodes inside reusable components. `toFormData()` prepares the request. Your code decides where to send it. Let `fetch` set the multipart boundary.

```ts
import { Renderer, Ref, Text } from '@moritzloewenstein/pdf-lib/typst-remote';

export async function renderPdf(origin: string, apiKey: string) {
	const report = new Renderer({ title: 'Monthly report' });
	report.setFooter(new Text([Ref.page(), ' / ', Ref.pages()]));
	report.add(new Text('Hello, world!'));
	const response = await fetch(new URL('/v1/render', origin), {
		method: 'POST',
		headers: { Authorization: `Bearer ${apiKey}` },
		body: await report.toFormData(),
	});
	if (response.status === 422) {
		const { code, message } = await response.json();
		throw new Error(`${code}: ${message}`);
	}
	if (!response.ok) throw new Error(`Render failed: ${response.status}`);
	return response.blob();
}
```

The worker measures labels and compiles the PDF in one request. Use `Ref` instead of pagination callbacks. A footer can have a separate first page: `report.setFooter(new Text(Ref.page()), { firstPage: new Text('Cover') })`. Use local `/typst` if you need `measure()`, custom layout nodes or page counts in JavaScript before rendering.

### Reuse fonts and images

By default, the client downloads URL resources and uploads their bytes. For recurring assets, save files under **Files** on the API key. The following helper sends only their names. Remote `addFont()` registers a font synchronously. The worker reads the font family, and the first registered family becomes the default.

```ts
import {
	Image,
	keyFile,
	Renderer,
} from '@moritzloewenstein/pdf-lib/typst-remote';

export function addBranding(report: Renderer) {
	report.addFont(keyFile('Inter-Variable.ttf'));
	report.add(new Image(keyFile('logo.png'), { width: 120, height: 40 }));
}
```

For automatic raster sizing, save the result of `rasterInfo(bytes)` at upload time and pass it as `info` on `Image`. Orientation defaults to `1`. Give saved SVGs fixed dimensions.

For HTTPS assets, `new Renderer({ delegateResources: true })` lets the worker download from resource origins configured on the API key. URLs include their query strings. If the client needs raster dimensions and you omit `info`, it requests the first 4 KiB and may download the full image. Browser requests still need CORS access.

## Raw Typst and deltaToTypst

Use `@moritzloewenstein/pdf-lib/typst-util` when you want to author pages, decorations, or other layout directly in Typst instead of using `Renderer` and nodes.

### Compile a Typst document

`renderTypst(source, { files? })` returns `Promise<Uint8Array>` with PDF bytes, or rejects on a compile error. `source` is the content of the virtual `/main.typ`. Supply includes and assets as strings or bytes in `files`; compilation does not resolve host files or remote packages. Compile trusted source only.

```ts
import { readFile, writeFile } from 'node:fs/promises';
import { renderTypst } from '@moritzloewenstein/pdf-lib/typst-util';

const source = await readFile('report.typ', 'utf8');
const pdf = await renderTypst(source, {
	files: { 'logo.png': await readFile('logo.png') },
});
await writeFile('report.pdf', pdf);
```

`createTypstRenderer({ wasmUrl?, fonts?, fontPreset? })` returns a promise for a reusable compile function with the same `(source, { files? })` signature. Use it for custom fonts (URL strings or font bytes) or to configure the compiler's WASM URL on first initialization. The compiler does not set the font in raw Typst source. To use the bundled family, write `#set text(font: "Source Sans 3")`.

In a Vite browser app, pass the emitted URL. Serve the WASM file from the same package version as the JavaScript, with the `application/wasm` MIME type. Consider compiling in a Web Worker to avoid blocking the UI.

```ts
import { createTypstRenderer } from '@moritzloewenstein/pdf-lib/typst-util';
import wasmUrl from '@moritzloewenstein/pdf-lib/typst-compiler.wasm?url';

const compile = await createTypstRenderer({ wasmUrl });
const pdf = await compile('= Report\nHello from Typst.');
```

### Reduce the browser download

Enable Brotli for `application/wasm` on your server or CDN. Precompress the compiler at build time if your host supports it. Keep the original `.wasm` URL and serve the compressed bytes only when the browser advertises `br` in `Accept-Encoding`. Return these headers for the Brotli response:

```http
Content-Type: application/wasm
Content-Encoding: br
Vary: Accept-Encoding
```

Keep gzip or uncompressed WASM available for other clients. Check the response headers and transferred bytes in the browser’s Network tab with caching disabled. Compression reduces transfer size, not the amount of WASM the browser compiles.

### Convert Quill Delta to source

`deltaToTypst(delta, options?)` returns a Typst source string synchronously. It does not fetch assets, load WASM, or return a PDF. Use the string in a Typst template or pass it to the compiler. It shares the conversion logic of the Typst `Delta` node; it does not translate jsPDF layouts.

```ts
import { deltaToTypst } from '@moritzloewenstein/pdf-lib/typst-util';

const source = deltaToTypst(
	{
		ops: [
			{ insert: 'Monatsübersicht' },
			{ insert: '\n', attributes: { header: 2 } },
			{ insert: 'Übersicht über die wichtigsten Änderungen.\n' },
		],
	},
	{ lang: 'de', textAlign: 'justify' },
);
```

It accepts `{ ops: [...] }` or an insert operation array. `DeltaToTypstOptions` supports `fontFamily`, `fontSize` (12 pt by default), `fallbackFont`, `color`, `lineHeight`, `lang`, `textAlign`, `paragraph`, `headings`, `headingStartLevel`, `orderedList`, `unorderedList`, `linkStyle`, `autoLinkBehavior`, `textDecorationThickness`, `image`, and `imagePath`.

For an image insert, `imagePath(source)` must return a local Typst path; provide matching bytes in `files` when compiling. As in `Delta`, `image` accepts `margin` (default: 4 pt above, 1 pt below, 0 on either side), individual margins, `maxWidth` and `maxHeight`. `textAlign` positions the image within the remaining width. Quill image `attributes.alt` is preserved in the generated source. Unsupported formats and non-image embeds are ignored.
