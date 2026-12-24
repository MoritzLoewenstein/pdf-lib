# pdf-lib

Create PDFs in JavaScript or TypeScript from rows, columns, text, tables, images and Quill Delta. Choose Typst for native typesetting or jsPDF for direct drawing.

[Documentation and playground](https://moritzloewenstein.github.io/pdf-lib/) · [Usage guide](docs/site/usage-guide.md) · [Engine comparison](docs/site/engines.md)

## Create a PDF in Node.js

Use Node.js 26 or newer. Both engines return layout dimensions in PDF points. You can pass lengths such as `'10mm'` directly or use `points('10mm')` in calculations.

```sh
npm install @moritzloewenstein/pdf-lib
```

Save as `report.mjs` and run `node report.mjs` to create `report.pdf`:

```js
import { writeFile } from 'node:fs/promises';
import { H1, Paragraph, Ref, Text } from '@moritzloewenstein/pdf-lib';
import { Renderer } from '@moritzloewenstein/pdf-lib/typst';

const report = new Renderer({ title: 'Monthly report', lang: 'en' });
report.setFooter(
	new Text([Ref.page(), ' / ', Ref.pages()], {
		textAlign: 'right',
		width: '100%',
	}),
);
report.add(
	new H1('Monthly report'),
	new Paragraph('Revenue increased by 12%.'),
);

const { pdf, diagnostics } = await report.toUint8Array();
if (!pdf) throw new Error(diagnostics.errors[0].message);
await writeFile('report.pdf', pdf);
```

Both engines accept the [same reusable nodes](docs/site/usage-guide.md#reuse-components). To switch engines, change only the `Renderer` import.

Both engines support `toUint8Array()` and `toArrayBuffer()` in Node.js and browsers. Each returns `{ pdf, totalPages, diagnostics, metrics }`. A render error sets `pdf` and `totalPages` to `null`. Warnings alone do not prevent output.

For longer reports, add a [linked table of contents](docs/site/usage-guide.md#contents-and-internal-links) or use [inline cross-references](docs/site/usage-guide.md#inline-cross-references). For example, `new Text(Ref.titleLink('#intro'))` displays the heading with `id: 'intro'` as a clickable title. Use `Ref.title('#intro')` for plain text.

Use [inline page numbers](docs/site/usage-guide.md#inline-page-numbers) in headers and footers, or a factory when the layout changes by page. You can [warm up Typst](docs/site/usage-guide.md#warm-up-typst-before-the-first-render) before the first request. [Render metrics](docs/site/usage-guide.md#render-metrics-and-diagnostics) show where time went and why layout repeated.

## Choose an import

| Package suffix  | Use it for                                                                                                                     |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| No suffix       | Shared nodes, settings, types and `points()` without loading either renderer.                                                  |
| `/typst`        | Renderer with the bundled Typst compiler. In browsers, [pass the WASM URL](docs/site/usage-guide.md#compile-a-typst-document). |
| `/typst-remote` | Prototype: build source, label measurements and a multipart upload without loading the compiler or bundled fonts.              |
| `/jspdf`        | Renderer with jsPDF and Yoga. Install the peers below.                                                                         |
| `/typst-util`   | Compile trusted Typst source or convert Quill Delta to source without loading WASM for the conversion.                         |

For `/jspdf` in pdf-lib 3.7, install the [scoped jsPDF package](https://www.npmjs.com/package/@moritzloewenstein/jspdf) and its peers:

```sh
npm install @moritzloewenstein/jspdf@^6.0.0 @moritzloewenstein/svg-pdf@^0.2.0 \
  @depup/pdf-lib__standard-fonts@1.0.0-depup.0 fast-png@^8 fflate@^0.8.4 \
  modern-gif@^2.1.0 @nktkas/webp@^1 @stacksjs/ts-bmp@^0.1.1 @stacksjs/ts-webp@^0.1.7
```

jsPDF 6 renders vector SVG in Node.js and browsers without a DOM. For pdf-lib 3.5 or 3.6, follow the [installation instructions for earlier versions](docs/site/usage-guide.md#install-for-jspdf).

## Try direct Typst layout

Import the experimental renderer from `/typst-direct` to build native Typst elements without generating and evaluating Typst source. The normal `/typst` export still defaults to source rendering.

```ts
import { Text } from '@moritzloewenstein/pdf-lib';
import { Renderer } from '@moritzloewenstein/pdf-lib/typst-direct';

const { pdf, diagnostics } = await new Renderer()
	.add(new Text('Hello'))
	.toArrayBuffer();
```

For `/typst-remote`, pass `new Renderer({ direct: true })`. The remote client sends `document.json` with its manifest and assets instead of `main.typ` and measurement calls. Use a worker from the same revision as the client.

Both direct paths use the same node JSON. JavaScript validates options and nesting, resolves authored nodes and collects assets. It preserves percentages, intrinsic sizes, flex weights and grid tracks as constraints. Rust measures text and images, lays out rows, columns and tables, reserves headers and footers, paginates and exports the PDF.

After module and font initialization, `/typst-direct` makes one WASM render call per document. Images travel alongside the JSON as bytes. Remote rendering needs one multipart request and no client WASM. Typst can repeat layout internally to settle page references without calling back into JavaScript. Calling `measure()` yourself is a separate operation.

Both Direct paths accept built-in nodes only. Pass nodes to `addPage`, `setHeader` and `setFooter`, including for explicit pages. Use `new Text([Ref.page(), ' / ', Ref.pages()])` for a page counter, `Ref.pageLink('#intro')` for a destination page and `TableOfContents` settings for a contents list. Direct rejects layout callbacks and custom nodes before invoking them. Rust measures automatic headers and footers at each page width. Set their heights explicitly if you need to read `contentHeight` in JavaScript before rendering.

Use `/typst` for arbitrary pagination callbacks or custom layout nodes. Its experimental `direct: true` compatibility path can still run JavaScript measurements and multiple render passes. Compare pagination and diagnostics on your documents before switching, especially for tightly constrained layouts.

In a browser, pass the emitted `@moritzloewenstein/pdf-lib/typst-direct.wasm?url` as `wasmUrl` to `/typst-direct`. Its optional `init()` loads only the direct module and default upright fonts. If using `/typst` with `direct: true`, use `directWasmUrl` instead and keep `wasmUrl` for source fallback. Both binaries ship in the package, and a session that uses both paths downloads both. Run `pnpm benchmark --direct` to compare warm renders of the same documents. Add `--typography` or `--backgrounds` for the specialized suites.

Run `pnpm benchmark --unique --no-cache` to measure typography with different word groups in every label. This keeps the word lengths and punctuation of the typography suite while changing the ends of words. `--no-cache` clears Typst layout data between documents; fonts and modules stay loaded.

For smaller browser downloads, precompress the emitted WASM with Brotli and configure your host to serve it as `application/wasm` with `Content-Encoding: br` when supported. Keep the original URL and serve a fallback to clients that don't accept Brotli.

## Generate Typst for a separate compiler

Import **both the renderer and all nodes** from `/typst-remote`. `await renderer.toFormData()` returns a `FormData` request body without compiling or sending it. Images and fonts registered with `addFont()` can still require downloads. Run the [Rust render service](server/README.md) and create an API key in its console. Keep private keys in your application backend. Treat a key shipped to a browser as public.

```ts
import {
	H1,
	Paragraph,
	Ref,
	Renderer,
	Text,
} from '@moritzloewenstein/pdf-lib/typst-remote';

const report = new Renderer({ lang: 'en', fontPreset: 'latin-greek' });
report.setFooter(new Text([Ref.page(), ' / ', Ref.pages()]), {
	firstPage: new Text('Monthly report'),
});
report.add(new H1('Revenue', { id: 'revenue' }), new Paragraph('Up 12%.'));
const response = await fetch('https://render.example.com/v1/render', {
	method: 'POST',
	headers: { Authorization: `Bearer ${apiKey}` },
	body: await report.toFormData(),
});
if (!response.ok) throw new Error(`Render failed: ${response.status}`);
const pdf = await response.blob();
```

To avoid repeated uploads, open **Files** on the key and save the font and logo once. The request contains their names only. Replacing a file updates subsequent renders; use versioned names for reproducible output. Anyone with that key can use the files, so don't store confidential data there.

```ts
import {
	Image,
	Renderer,
	keyFile,
} from '@moritzloewenstein/pdf-lib/typst-remote';

const report = new Renderer({ fontPreset: 'none' });
report.addFont(keyFile('Inter.ttf'));
report.add(new Image(keyFile('logo.png'), { width: 120, height: 40 }));
const form = await report.toFormData();
```

For automatic raster sizing, pass `info: rasterInfo(bytes)` from the same import. You can compute and store this metadata at upload or build time and reuse it without the original bytes. Its width and height already account for JPEG orientation. If you supply the metadata yourself, `orientation` defaults to `1` (no rotation or reflection). Saved SVGs need fixed dimensions.

By default the browser uploads all resources. `delegateResources: true` sends HTTPS image and font URLs, including query parameters, to the render host. It grants no permissions. Configure allowed origins on the server alongside the API key. Only delegate resources that the host can access without browser credentials.

```ts
import { Image, Renderer, Text } from '@moritzloewenstein/pdf-lib/typst-remote';

const cdn = 'https://cdn.example.com';
const report = new Renderer({ delegateResources: true });
report.addFont(`${cdn}/Inter-Variable.ttf`);
report.add(
	new Image(`${cdn}/logo.png`, { width: 100, height: 20 }),
	new Text('Revenue', { fontWeight: 'bold' }),
);
const form = await report.toFormData(); // No browser downloads for this document.
```

Remote `addFont()` registers a URL or `Uint8Array` synchronously. The first registered family becomes the default, even when several families match. Use the native family name on text, or pass `{ fontFamily: 'Report' }` to `addFont` to define an alias. Register separate italic files when needed. The worker reads the actual families in registration order into `computed.json` (`fonts` array). Typst selects the matching face and variable axes. Invalid font files and unknown family names are diagnosed at render time. The local API still detects faces in `await addFont()`.

Delegated raster images that need intrinsic dimensions (including automatic sizing and some `objectFit` modes) request the first 4 KiB. Incomplete headers or HTTP 416 trigger a full download. These requests require browser CORS access. SVG intrinsic sizing reads the full SVG. Prefer immutable URLs so the worker sees the same dimensions. For other images `await report.getImageDimensions(url, { byteRange: true })` explicitly requests a prefix. Custom `fetch` implementations should forward the second argument to preserve `Range`.

The multipart fields are `main.typ`, `computations.json`, uploaded assets keyed by virtual path, ordered repeated `font` uploads, and `manifest` as JSON text. Example with a delegated font followed by one uploaded face:

```json
{
	"version": 2,
	"fontPreset": "latin-greek",
	"styles": "normal",
	"resources": { "assets/image-0": "https://cdn.example.com/logo.png" },
	"fonts": [
		{ "url": "https://cdn.example.com/Inter-Variable.ttf" },
		{ "upload": 0 }
	]
}
```

If implementing your own HTTP host, authenticate the API key and load its resource origins from trusted server configuration. Pass canonical HTTPS origins (e.g. `https://cdn.example.com`, without a trailing slash) to `pdf_lib_typst::worker::Manifest::parse(&manifest_bytes, &allowed_origins)`. The [native Rust worker](typst/wasm/src/worker.rs) rejects the whole request if any HTTPS URL fails the exact origin check. An empty list permits uploads and saved files only. Resolve `key-file:` names exclusively within the authenticated key. Never use request fields to configure the allowlist.

After successful validation, fetch `manifest.urls()` into a map keyed by URL and supply the selected Source Sans 3 preset faces (`normal`, `italic`, `both` or `none`), honoring custom overrides. `manifest.resolve(assets, uploads, downloads, preset)` returns `(worker, assets)` on success. Call `worker.render(source, assets, Some(&computations))` with the source string and raw JSON bytes. Always send `computations.json`, even when it contains `{}`.

**The host must enforce its own download policy.** Allow only trusted HTTPS origins and public destinations, disable redirects and credential forwarding, and limit download sizes, counts and time. Treat uploaded source as untrusted and isolate workers with resource limits.

`computations.json` maps IDs to `measure_labels` batches. A width can be omitted (intrinsic), a number in points, or an expression using `min`, `sub` and references. For example, `{"min":[82,{"ref":"m0","index":0,"field":"width"}]}` wraps at the smaller of 82 pt and the first label's natural width in `m0`. The worker resolves ready calls until none remain, rejects cycles or missing results, and writes `computed.json` in memory, e.g. `{"m0":[{"width":45.5,"height":17.1}]}`. **When there are calls, compiling `main.typ` alone is insufficient.** No measurement result travels back to the browser.

Use `Ref.pageLink('#revenue')` instead of a destination callback. Typst measures static decorations and reserves the taller footer variant. Only the source mode supports `addPage(() => ...)` to read the selected page's `contentWidth` and contents factories to arrange known headings. The remote API omits pagination callbacks, `contentHeight`, `measure()`, custom layout nodes and PDF export. It rejects even prebuilt shared nodes because their types can hide callbacks or mutable children.

The generator batches plain horizontal bundled labels for default or English documents, including eligible fixed grid cells, static decorations and vertical flex bases. Measurements that depend on rich markup, custom typography, pagination, wrapping rows or a region known only during layout stay in Typst. The generated Typst packs rows using the bases and gaps, and distributes each line's free space by grow weight. When an item reaches `maxWidth`, the remaining items share its excess. Nested rows and columns use the resulting widths. These are pdf-lib's flex rules, not browser CSS: there is no `flex-shrink`.

TypeScript cannot inspect captured variables, recover erased settings, or prove that dynamic trees fit. Untyped JavaScript, casts and `any` can bypass type checks. The service rejects unknown font families and checks available flex space, dedicated pages, fixed heights, text cell widths and reserved decoration heights. [HTTP 422 responses](server/README.md) include a `code` and `message`. This experimental renderer does not reproduce all local overflow, fragmentation, empty-content or diagnostic behavior. Use `/typst` when you need those checks or exact measurements in JavaScript.

## Rendering performance

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/render-time-dark.svg">
  <img src="images/render-time.svg" alt="Median total warm render time in milliseconds for Typst and jsPDF across the shared playground examples, by release.">
</picture>

Each round times `toUint8Array()` across the [playground examples](playground/cases) common to all releases. The benchmark excludes startup and document construction. It uses each release’s examples and renderer, including inline `Ref` counters from 3.3 and the scoped jsPDF package from 3.6.

In this run, the eight shared examples took 601 ms with jsPDF in 3.7, down from 631 ms in 3.6. Typst took 672 ms, up from 667 ms. These examples don't use SVG.

In a separate Chromium benchmark, rendering 30 copies of the [vector SVG fixture](tests/fixtures/vector.svg) with jsPDF took **18.8 ms in 3.7 versus 40.0 ms in 3.6** (median of 80 warm renders per version). Both versions preserved vector paths and gradients. Version 3.7 also rendered the same document in Node.js in 21.6 ms.

### Individual examples in 3.7.0

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/render-time-examples-dark.svg">
  <img src="images/render-time-examples.svg" alt="Median warm render time in milliseconds for Typst and jsPDF on each example in the latest benchmarked release.">
</picture>

Typography first appeared in 3.3 and Line height in 3.5, so both appear only in the per-example comparison. Run [`pnpm run benchmark:charts`](playground/README.md#release-benchmarks) to regenerate both charts.

## Develop locally

For the same toolchain as CI, use Node.js from [.node-version](.node-version) and pnpm from [package.json](package.json). Run `pnpm install --frozen-lockfile`. In an orb, `.agents/setup` installs both the toolchain and dependencies.

- Run `pnpm run typecheck` and `pnpm run test:pdf` for type checks and jsPDF regression tests without building Typst.
- [Build Typst](#rebuild-the-bundled-engines) before running `pnpm test`, `pnpm build`, `pnpm run docs:build`, or the [Typst playground](playground/README.md). The published package includes the compiler.
- To preview the docs, serve `docs/site/dist` with `Access-Control-Allow-Origin: *` so the isolated playground can load its bundles. GitHub Actions deploys the site on pushes to `main`.

See the [implementation guide](docs/implementation.md) for layout responsibilities and tests.

## Rebuild the bundled engines

- Typst: With `rustup`, install the toolchain in [rust-toolchain.toml](typst/wasm/rust-toolchain.toml), including `wasm32-unknown-unknown` and `rust-docs`. Run `cargo +1.93.0 install --locked wasm-bindgen-cli --version 0.2.130`, then `pnpm run build:typst`. The generated JavaScript and WASM are not checked in. For Direct WASM only, [direct-library.mjs](typst/wasm/direct-library.mjs) copies two pinned Typst crates into `target` to omit scripting globals, source highlighting and citation rules. Review these patches when updating Typst. The source compiler and remote worker use the unmodified crates.
- Yoga: Run `bash yoga/build.sh` on Linux x64 only when regenerating the checked-in module and notices. The script pins and verifies Yoga and Emscripten.

## Publish to npm

To release, bump the version in `package.json` and land the change on `main`. After CI checks pass, GitHub Actions publishes the public tarball with an npm provenance attestation. Pull requests do not publish, and pushes that keep an already-published version skip publishing.

In the npm package settings, configure a GitHub Actions trusted publisher for `MoritzLoewenstein` / `pdf-lib` / `ci.yml` / environment `npm` and enable **Allow npm publish**. CI does not require an npm token.
