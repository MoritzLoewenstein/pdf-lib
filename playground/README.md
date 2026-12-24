# PDF Playground

Use this folder for manual PDF rendering tests without touching production build output.

Use Node.js 26 or newer. CI uses the version in [.node-version](../.node-version). The scripts run TypeScript directly. [Build the compiler](../README.md#rebuild-the-bundled-engines) before running local Typst cases, `pnpm run benchmark` or a release candidate benchmark. Published versions use their own bundled compilers.

## Commands

- `node playground/render-test-pdfs.ts`
  Renders all registered cases with jsPDF (the default) to `playground/output/*.pdf`.

- `node playground/render-test-pdfs.ts --engine=jspdf basic-layout`
  Renders only `basic-layout` with jsPDF. Omit `--engine=jspdf` to use the default.

- `pnpm run playground basic-layout`
  Renders only `basic-layout` with Typst to `playground/output/typst/basic-layout.pdf`.
  Omit the case name to render all cases. The separate directory lets you compare
  engines without overwriting the jsPDF files.

- `node playground/render-test-pdfs.ts --engine=typst-direct`
  Renders all cases to `playground/output/typst-direct/`. The typography case
  uses the built-in contents list and the same footer on every page because
  Direct accepts declarative nodes only.

- `node playground/render-test-pdfs.ts --list`
  Lists available case names.

- `pnpm run test:pdf`
  Checks every example's pagination and content with jsPDF and runs the [focused layout tests](../tests/regression/README.md).

- `pnpm run test:pdf:update`
  Updates the small layout fixtures, not the playground examples.

- `pnpm run benchmark --no-cache`
  Clears Typst's memoized results between documents for both Typst engines.
  WASM and fonts stay loaded. A document can still reuse results within its
  own layout passes. Cache clearing happens outside the timer. Combine with
  `--typography` or `--backgrounds`; results use the `-no-cache.json` suffix.
  The raw samples include compiler and PDF export times in milliseconds.
  jsPDF runs unchanged.

- `pnpm run benchmark --backgrounds`
  Compares 100 cards on ten pages with solid fills, page images, cover, contain,
  horizontal, full and dense tiling. Also compares ten 20-row tables (600 cells)
  with no fill, solid colors, cover images and dense tiling on every cell.
  Each engine runs two warmups and eleven
  measured rounds. Results go to `playground/output/benchmark-backgrounds.json`.

- `pnpm run benchmark --typography`
  Compares 100 plain labels over ten pages with tracked uppercase text, nowrap,
  two-line clamping and fixed-height truncation. Each engine runs two warmups
  and five measured rounds with different labels. Results go to
  `playground/output/benchmark-typography.json`.

- `pnpm run benchmark`
  Runs 12 offline workloads each for jsPDF, Typst and Typst Direct. Each engine runs in three fresh Node.js
  processes, one at a time. Each process warms up for two rounds, then measures
  four rounds. The workload order rotates so each case runs in every position
  once. Typst also measures first use including WASM initialization once per
  process and repeats the text document immediately after each warm text sample.
  Neither extra measurement counts toward the warm suite total.

  Each sample builds a fresh document. PDF.js checks the page count outside the
  timed section (20 for flex pagination, 10 otherwise). The report shows medians
  for build time, render time, PDF size and changes in RSS and used JS heap.
  Memory changes are not peaks and can be negative after garbage collection.
  The suite time is the median of the per-round render totals. MAD is the median
  absolute deviation from the median render time, expressed as a percentage of
  that median. A larger MAD means more variation between samples.

  The command overwrites `playground/output/benchmark.json` with the raw samples
  and Node.js version. Compare revisions with the same benchmark and Node.js
  version on an idle machine. Warm medians are not comparable to the previous
  single-pass timings. This is not a CI performance gate.

Open the two versions of a case side by side and follow the checks printed in the
PDF. Compare the stated behaviors, not pixel equality between the engines.

## Release benchmarks

Run `pnpm run benchmark:charts` from the repository root after `pnpm install`.
For an unpublished version, [build Typst](../README.md#rebuild-the-bundled-engines)
first. The script builds that version from the checkout when its entry contains
only a version number. Replace that entry with the release pins after publishing.
Use a full Git checkout with `tar` and access to the npm registry. The script
downloads the pinned releases, verifies their SHA-512 hashes and extracts the
matching cases and assets from Git. For 3.0 through 3.5 it installs `jspdf@4.2.1`
and `fast-justify@0.0.2` in a temporary directory with npm. For 3.6 it installs
`@moritzloewenstein/jspdf@5.1.0` separately. Other dependencies
come from the checkout.

Each engine and release runs in two separate Node.js processes, reversing the
order on the second pass. Each process warms up for two rounds, then measures
five rounds with rotating case order. Each case builds a fresh document before
timing `toUint8Array()`. The release chart takes the median of round totals for
shared cases. The second chart shows each case’s median for the last release.

The command writes light and dark SVGs to `images/`. To redraw them from
`playground/output/benchmarks.json` without timing again, run
`node playground/render-charts.ts`. To include a new release, append its version,
source commit and npm `dist.integrity` digest (without `sha512-`) to
[benchmark-releases.ts](benchmark-releases.ts).

## Layout showcase: Orbit After Dark

The [`test-everything` case](cases/test-everything.ts) is a three-page festival zine: box styling and wrapped rows, Grid and Table, then typography and media. Render it with both engines to compare the same layout:

```sh
node playground/render-test-pdfs.ts --engine=jspdf test-everything
node playground/render-test-pdfs.ts --engine=typst test-everything
```

## Typography: Reading Type

The [line-height case](cases/line-height.ts) compares three `lineHeight` values across seven `textBox` settings, then shows every `textBoxTrim` and `textBoxEdge` pair. Run `node playground/render-test-pdfs.ts line-height` and `pnpm run playground line-height` to compare the same samples in jsPDF and Typst.

The [typography case](cases/typography.ts) pairs DejaVu Serif headings with Source Sans 3 paragraphs. Open the exported PDF and follow a title or page number in the automatic contents list. The footer links back to the list. Try renaming a section to see the contents update.

```sh
node playground/render-test-pdfs.ts typography
node playground/render-test-pdfs.ts --engine=typst typography
```

## Illustrated field guide: Low Water

The [`low-water` case](cases/low-water.ts) combines asymmetric borders and corners, sideways text, wrapped specimen cards and justified rich text. Check that the field log repeats both header rows on page 4, the comparison grid follows observation 29, and the footer expands to the landscape chart on page 5.

```sh
node playground/render-test-pdfs.ts low-water
node playground/render-test-pdfs.ts --engine=typst low-water
```

## Add your own case

1. Create a new file in `playground/cases/`.
2. Export a `PdfTestCase` object. Import nodes from `../../index.ts` and add them
   to the renderer passed to `build(renderer, context)`.
   Specify dimensions in PDF points (72 points per inch).
3. Register it in `playground/cases/index.ts`.
