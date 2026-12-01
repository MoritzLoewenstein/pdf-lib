# PDF library rework

Keep both engines and the raw Typst API. Keep `./jspdf`, `./typst`, and `./typst-util` independently importable. Preserve working pagination and layout during the infrastructure changes; make intentional API and layout breaks separately so their effects are reviewable.

## Order of work

1. [x] **Baseline and isolate.** Ran the existing PDFs, made `jspdf` and `@pdf-lib/standard-fonts` optional peers, and audited browser bundle inputs. Added the 50-page benchmark with remote images, wrapped text and bottom-to-top text.
2. [x] **Own both WASM builds.** Split `jspdf/`, `typst/`, `shared/`, and `yoga/` while keeping public entry points. Build Yoga and Typst directly from pinned upstream source, without third-party JS wrappers. Keep raw `.typ`, virtual files, custom fonts, measurements, and Node/browser WASM loading. Build and package notices with the libraries.
3. [x] **Move jsPDF flex rows to Yoga.** Yoga handles horizontal position, wrapping, gap, and justification with web defaults. Keep explicit widths and jsPDF's padded boxes, normal-flow columns, text measurement, drawing, and pagination. Existing PDF regressions cover these boundaries.
4. [x] **Share document semantics.** Added `Paragraph`, `Heading` and `H1`–`H6`, ordered/unordered lists, and `ListItem`. Both public nodes and Quill Delta lower to the same rich-content model; font size and line height are block-level. Verified native Typst lists, marker and continuation gutters, nested bullets, `listItemGap`, and wrapped explicit links by inspecting PDF coordinates and annotations.
5. [x] **Add tables.** Shared cells and rows; verified repeated headers in both engines and native Typst table tagging. jsPDF splits between rows and rejects a row too tall to fit with its header. Typst can clip an oversized, unbreakable row. Fixed widths cover column configuration without a `TableColumn` class.
6. [x] **Investigate CSS margin collapse and migrate names.** Rated vertical and horizontal behavior separately in [review.md](./review.md). Renamed the concrete classes and decoration setters; updated the examples and migration instructions.
7. [x] **Review parity and measure again.** Ranked native features and API deviations, identified shared logic versus work best kept native, and re-ran package, browser, benchmark and PDF checks. See [review.md](./review.md) for the results.

## Follow-up order

1. [x] Implement nonnegative sibling margin collapse in both engines. Omit margins at page edges, skip zero-height nodes without losing explicit breaks, and leave flex items and container boundaries out of collapse.
2. [ ] Evaluate document metadata/tagging options and SVG image parity, then lower-priority options in the review. These are ranked proposals, not part of this rework.
