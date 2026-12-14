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

const report = new Renderer({ title: 'Monthly report', language: 'en' });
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

| Package suffix | Use it for                                                                                                                     |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| No suffix      | Shared nodes, settings, types and `points()` without loading either renderer.                                                  |
| `/typst`       | Renderer with the bundled Typst compiler. In browsers, [pass the WASM URL](docs/site/usage-guide.md#compile-a-typst-document). |
| `/jspdf`       | Renderer with jsPDF and Yoga. Install the peers below.                                                                         |
| `/typst-util`  | Compile trusted Typst source or convert Quill Delta to source without loading WASM for the conversion.                         |

For jsPDF, install these additional packages:

```sh
npm install jspdf@^4.2.1 @depup/pdf-lib__standard-fonts@1.0.0-depup.0
```

For vector SVG with jsPDF, also install `svg2pdf.js@^2.9.0` and render in a browser. For SVG in Node.js, use Typst.

## Rendering performance

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/render-time-dark.svg">
  <img src="images/render-time.svg" alt="Median total warm render time in milliseconds for Typst and jsPDF across the shared playground examples, by release.">
</picture>

Each round times `toUint8Array()` across the [playground examples](playground/cases) common to all releases. The benchmark excludes startup and document construction. It uses each release’s examples, so the 3.3 result includes the switch to inline `Ref` counters.

### Individual examples

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/render-time-examples-dark.svg">
  <img src="images/render-time-examples.svg" alt="Median warm render time in milliseconds for Typst and jsPDF on each example in the latest benchmarked release.">
</picture>

Typography first appeared in 3.3, so it only appears in the per-example comparison. Run [`pnpm run benchmark:charts`](playground/README.md#release-benchmarks) to regenerate both charts.

## Develop locally

For the same toolchain as CI, use Node.js from [.node-version](.node-version) and pnpm from [package.json](package.json). Run `pnpm install --frozen-lockfile`. In an orb, `.agents/setup` installs both the toolchain and dependencies.

- Run `pnpm run typecheck` and `pnpm run test:pdf` for type checks and jsPDF regression tests without building Typst.
- [Build Typst](#rebuild-the-bundled-engines) before running `pnpm test`, `pnpm build`, `pnpm run docs:build`, or the [Typst playground](playground/README.md). The published package includes the compiler.
- To preview the docs, serve `docs/site/dist` with `Access-Control-Allow-Origin: *` so the isolated playground can load its bundles. GitHub Actions deploys the site on pushes to `main`.

See the [implementation guide](docs/implementation.md) for layout responsibilities and tests.

## Rebuild the bundled engines

- Typst: With `rustup`, install the toolchain in [rust-toolchain.toml](typst/wasm/rust-toolchain.toml), including `wasm32-unknown-unknown` and `rust-docs`. Run `cargo +1.93.0 install --locked wasm-bindgen-cli --version 0.2.130`, then `pnpm run build:typst`. The generated JavaScript and WASM are not checked in.
- Yoga: Run `bash yoga/build.sh` on Linux x64 only when regenerating the checked-in module and notices. The script pins and verifies Yoga and Emscripten.

## Publish to npm

To release, bump the version in `package.json` and land the change on `main`. After CI checks pass, GitHub Actions publishes the public tarball with an npm provenance attestation. Pull requests do not publish, and pushes that keep an already-published version skip publishing.

In the npm package settings, configure a GitHub Actions trusted publisher for `MoritzLoewenstein` / `pdf-lib` / `ci.yml` / environment `npm` and enable **Allow npm publish**. CI does not require an npm token.
