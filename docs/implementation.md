# How the renderers divide layout work

The [usage guide](site/usage-guide.md) describes the public contract. The engines share settings and validation, but they measure and paginate independently. Test page boundaries in both engines rather than comparing their PDFs pixel for pixel.

## Shared rules

- [Inline references](../shared/reference.ts) use the heading registry in [Document](../shared/document.ts) for titles. Typst reads the physical page from the destination's location. jsPDF resolves destinations after drawing and repeats layout if a label changed. Header and footer counters use native Typst counters when their boxes permit it.
- [Border geometry](../shared/borders.ts) supplies both engines with corner arcs and joins. Typst uses precomputed curves for fixed dimensions and computes the final coordinates during layout for flexible boxes.
- [Node settings](../shared/node-settings.ts), [page margins](../shared/renderer.ts) and [page sizes](../shared/page-size.ts) resolve absolute lengths to PDF points. Both engines measure, paginate and draw in points. Only image metadata uses intrinsic pixel dimensions.
- [Layout diagnostics](../shared/layout-diagnostics.ts) check tree ownership, geometry and fit. These checks concern layout boxes, not every painted glyph or custom drawing. See [diagnostic tests](../tests/layout-diagnostics.test.ts) and [page breaks](../tests/page-break.test.ts).
- [Rich text](../shared/rich-text.ts), [Delta](../shared/delta.ts) and [headings](../shared/headings.ts) define common inputs and styles. [Image sizing](../shared/image-size.ts) fits content inside padding and borders.
- [Table tracks](../shared/table.ts) resolve spans, gaps and cell insets. Fixed tracks consume the width budget first. Fractional tracks divide the remainder. [Table tests](../tests/table.test.ts) cover fit, repeated headers and PDF structure.

## jsPDF measures and paints boxes

[Renderer](../jspdf/Renderer.ts) prepares assets, validates nodes, splits the flow into pages and draws them. [Yoga](../yoga/bridge.cpp) only returns horizontal offsets and wrap-line indices for fixed child widths. [Row](../jspdf/Row.ts) still handles heights and fragmentation. [Column](../jspdf/Column.ts) stacks children without Yoga.

[Text](../jspdf/Text.ts) and [Delta](../jspdf/Delta.ts) use [paragraph layout](../shared/paragraph-layout.ts) for dictionary hyphenation and `fast-justify` for eligible justified paragraphs. Lists and rich-text headings use greedy wrapping. Check [PDF integration tests](../tests/integration/) for cross-engine behavior and [jsPDF regression tests](../tests/regression/README.md) for playground pagination and layout geometry.

## Typst lays out declarative nodes

The [local renderer](../typst.ts) and [remote client](../typst-remote.ts) serialize built-in nodes and supply assets separately. Percentages, intrinsic sizes, flex weights and grid tracks stay in the document as constraints. Neither path runs JavaScript layout callbacks.

The [Rust renderer](../typst/wasm/src/direct.rs) constructs native Typst elements, measures decorations at each page width, paginates and exports the PDF. Typst can repeat layout internally to resolve page references. Local rendering uses WASM; the [native worker](../server/worker.rs) receives the same document JSON and resolved assets. Check [Cargo.toml](../typst/wasm/Cargo.toml) for the pinned fork and revision.

## Documentation build

The [reference generator](site/api-reference.mjs) reads both node entry points. Change the exported TypeScript declarations and their comments rather than editing generated signatures. The docs use matching Parcel prereleases and the `typescript-docs` alias for the TypeScript 6 JavaScript compiler API, independently of the project compiler.
