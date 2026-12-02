# Overnight work: December 2, 2026

## Renderer changes

- **Document metadata:** Both renderers accept `title`, `author`, and `language` and write them into the PDF. Typst also uses the language for typesetting, including hyphenation. jsPDF uses the set of language codes supported by its native API.
- **Automatic links:** The renderer, `Paragraph`, `Delta`, and `deltaToTypst` expose `autoLinkBehavior`. The default `linkUnstyled` preserves the text style; `link` applies link styling; `none` disables automatic annotations. Recognition is for bare HTTP(S) URLs within one rich-text run. Every wrapped fragment targets the full URL, and explicit links are unchanged.
- **Lists:** Ordered markers align on their right edge, so `9.` and `10.` have the same gap to the item text. Replace `listItemGap` with `gap` on `orderedList` and `unorderedList`; the old `listIndent` is replaced by each kind's `indent`. Node overrides inherit renderer defaults field by field. Existing default nesting geometry is preserved.
- **Vector SVGs:** Both engines export `Svg`. Typst supports SVG in Node and browsers and can tag its alternative text. jsPDF requires a full browser DOM and the optional `svg2pdf.js` peer; it does not silently rasterize or provide SVG alt-text tags. See the [SVG guide](../README.md#render-vector-svgs) for source, sizing, and compatibility limits.
- **Page breaks:** Both engines export `PageBreak`. The default `skipIfEmpty: true` collapses unnecessary boundaries; set it to `false` to keep intentional blank body pages, including their normal headers and footers. Use it in the main document flow or in variable-height `SplittableColumn` chains, not in rows, fixed boxes, explicit `addPage` content, or decorations. See the [page-break guide](../README.md#explicit-page-breaks).

## Reviews and decisions

- [Manual implementation inventory](./implementation.md): 22 features with per-engine status, implementation, known issues, and source or test references.
- [Table review](./table_review.md): Existing `headerRows` already produces native Typst `TH` tags and repeats the header without stranding it above a row that fits on the next page. No `TableHeader` class is needed. First-column row headers need experimental Typst accessibility support not enabled in the bundled compiler; jsPDF tables are untagged.
- [Layout node review](./layout_review.md): Keep the current row, column, and text variants for now. Unsplittable nodes skip internal fragmentation, not measurement and page placement; oversized nodes can still overflow. Consider `breakInside: 'auto' | 'avoid'` separately from overflow validation in a future API change.
- [Layout engine review](./layout_engine_review.md): Keep Yoga for jsPDF row geometry and native Typst for shaping and paged layout. Evaluate Taffy only if broader CSS Flexbox or Grid support is needed; do not swap it in for Typst's typesetter. The reviewed `taffy-layout@4.1.1` WASM was 647,359 bytes raw and 229,160 bytes gzip-9, versus 43,849 and 20,941 bytes for the current Yoga WASM. These are binary sizes, not end-to-end bundle sizes.
- [Raw Typst guide](../README.md#compile-handwritten-typst): Existing `Node.content()` and `Node.toTypst()` already allow trusted inline Typst. The renderer still owns header/footer spacing; use `renderTypst` or `createTypstRenderer` when handwritten Typst needs to own the page layout.

## CI and verification

- CI check and packaging jobs share the compiled Typst WASM cache keyed to native build inputs. A cache miss builds Typst and can reuse Cargo's cache; a compiled cache hit skips the Rust setup and build. Yoga already ships a checked-in WASM build and is not rebuilt by normal CI.
- Local integration passed 223 tests, TypeScript checking, Biome with warnings treated as errors, and the package build. PDF checks inspected metadata, annotation destinations, table structure and pagination, vector output, and page-break behavior. The rendered SVG and intentional blank-page examples were also inspected.
- The cache exercise restored a byte-identical package without Rust installed. A cold native build took 6m43s and a warm Cargo rebuild took 0.50s in the test environment. These are local measurements, not hosted CI savings.
