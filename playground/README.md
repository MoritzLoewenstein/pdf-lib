# PDF Playground

Use this folder for manual PDF rendering tests without touching production build output.

Use the Node.js version pinned in [package.json](../package.json). The scripts run TypeScript directly. [Build the compiler](../README.md#rebuild-the-bundled-engines) before running Typst cases or the benchmark. jsPDF cases run without it.

## Commands

- `node playground/render-test-pdfs.ts`
  Renders all registered cases with jsPDF (the default) to `playground/output/*.pdf`.

- `node playground/render-test-pdfs.ts --engine=jspdf basic-layout`
  Renders only `basic-layout` with jsPDF. Omit `--engine=jspdf` to use the default.

- `pnpm run playground basic-layout`
  Renders only `basic-layout` with Typst to `playground/output/typst/basic-layout.pdf`.
  Omit the case name to render all cases. The separate directory lets you compare
  engines without overwriting the jsPDF files.

- `node playground/render-test-pdfs.ts --list`
  Lists available case names.

- `pnpm run test:pdf`
  Runs the jsPDF snapshot-based regression tests for all cases.

- `pnpm run test:pdf:update`
  Updates PDF regression snapshots when expected output changes.

- `pnpm run benchmark`
  Generates a 50-page PDF with each engine: four image-and-text rows per page, six remote Unsplash images reused across the document, and bottom-to-top labels. It checks the page count and reports total render wall time, time with an image request active, and peak request concurrency. The network-idle remainder is not pure CPU time; layout can overlap network requests. This command needs internet access and is not a CI performance gate.

Open the two versions of a case side by side and follow the checks printed in the
PDF. Compare the stated behaviors, not pixel equality between the engines.

## Layout showcase: Orbit After Dark

The [`test-everything` case](cases/test-everything.ts) is a three-page festival zine: box styling and wrapped rows, Grid and Table, then typography and media. Render it with both engines to compare the same layout:

```sh
node playground/render-test-pdfs.ts --engine=jspdf test-everything
node playground/render-test-pdfs.ts --engine=typst test-everything
```

## Add your own case

1. Create a new file in `playground/cases/`.
2. Export a `PdfTestCase` object. Use the constructors from the `engine` passed to
   `build`, not imports from a specific renderer, so the case works with both engines.
3. Register it in `playground/cases/index.ts`.
