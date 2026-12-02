# Table API and accessibility review

The existing `headerRows` API supplies semantic column headers in Typst; a separate `TableHeader` class is not needed. Keep the current pagination: it already moves a header with its first body row. Accessible first-column (row) headers are **not supported by this package's current compiler or node API**.

Reviewed against the bundled Typst **0.15.1** dependency and its generated WASM, with the Typst documentation consulted on 2026-12-02.

## Column headers and PDF tags

`Table`, `TableRow`, and `TableCell` are available from both `/typst` and `/jspdf` (the root entry point aliases `/jspdf`). `TableCell` accepts plain text or rich-text runs; `TableRow` contains cells in left-to-right order. All rows must have the same nonzero cell count.

Set `headerRows` to the number of contiguous leading rows that label the columns:

```ts
new Table(
	renderer,
	[
		new TableRow([new TableCell('Region'), new TableCell('Total')]),
		new TableRow([new TableCell('North'), new TableCell('42')]),
	],
	{ headerRows: 1, columnWidths: [180, 80] },
);
```

- Typst emits a native `table` and wraps those leading rows in `table.header(repeat: true, ...)`. PDF structure inspection verifies `Table`, `TR`, `TH`, and `TD` tags. `headerRows` is semantic, not merely a request to repeat text or make it bold.
- With `headerRows` omitted (default `0`), Typst still emits `Table`/`TR`/`TD` tags, but no header cells. Thus a header is not required for _table tagging_, but must be declared when the data has column labels. Do not mark an ordinary data row as a header just to obtain tags.
- Typst explicitly recommends `table.header` even for a single-page table because it adds accessibility metadata. A separate TypeScript `TableHeader` wrapper would duplicate the existing setting without improving the output.
- jsPDF repeats the same leading rows visually but emits **no PDF structure tags**, with or without `headerRows`. This API does not promise equivalent accessibility between engines.

## First-column (vertical) headers

Here, a vertical header means cells in the first column that label their respective rows, not rotated text.

Typst's `table.header` explicitly does **not** support header columns or isolated header cells. Wrapping a first column in it is not an accessible workaround: the function describes heading rows and applies column-header semantics.

Typst documents the following experimental PDF-specific solution:

```typst
// Requires a Typst compiler with the a11y-extras feature enabled.
#table(
  columns: 3,
  table.header(
    pdf.header-cell(scope: "both")[Nutrient],
    [Per 100g], [Per serving],
  ),
  pdf.header-cell(scope: "row")[Protein], [8g], [12g],
  pdf.header-cell(scope: "row")[Fat], [12g], [18g],
)
```

`pdf.header-cell` accepts `scope: "row"`, `"column"` (default), or `"both"`, plus a nesting `level`. Its argument may be content or an explicit `table.cell(...)`. `pdf.data-cell` can override a header-section cell to be a data cell. These APIs are temporary, PDF-specific, and gated behind `a11y-extras`; Typst warns they may move or be removed.

**Package limitation:** `typst/wasm/src/lib.rs` builds `Library::default()` without enabling experimental features. Neither `Renderer`, `createTypstRenderer`, nor `renderTypst` offers a feature-switch option. Direct compilation with the bundled WASM of `#table(columns: 2, pdf.header-cell(scope: "row")[Name], [Value])` fails with `module pdf does not contain header-cell`. `table.cell(scope: "row")` also fails with `unexpected argument: scope`. Setting the native CLI's `TYPST_FEATURES` environment variable does not configure this embedded compiler.

The node API has no `headerColumns`, cell scope, or individual header-cell setting. A bold first-column label remains a `TD`, not an accessible row header. Handwritten `.typ` passed to this package is not an escape hatch for the experimental API. For accessible row headers today, use an external Typst compiler with `--features a11y-extras`, or restructure the information as text or a table with column labels. This review does not introduce a misleading node option that cannot compile. Future support would need an explicit compiler feature decision, a scoped-cell API, a WASM rebuild, and PDF header-association verification.

## Repetition and page breaks

For rows that fit in a fresh page body together with the header, neither engine strands the leading header before a page break. Typst owns native table pagination; jsPDF's table splitting avoids emitting a fragment consisting only of the header while body rows remain. No pagination rewrite was necessary.

PDF-output tests verify:

- A single header that fits near the bottom of a page moves to the next page with a short first body row.
- A two-row header that fits near the bottom moves as a unit with a wrapped first body row. A fitting-header-only control confirms this is not just the header itself being too tall; a fresh-page control confirms there is no unnecessary break.
- On a continuation page, both header rows repeat before the moved wrapped row; text order, complete row content, fixed column positioning, and the link destination are preserved.

These are real PDF compilations and text/structure extractions, not assertions against generated source. The initial page may contain only the deliberately inserted filler when the entire first fragment moves. A header-only table (`headerRows === rows.length`) legitimately has no body and is not an orphaned header.

### Unsupported cases and limits

- Rows are unbreakable. jsPDF rejects a body row that cannot fit with its repeated header in a fresh page body. Typst can overflow/clip oversized rows; the existing regression verifies that the missing tail is not continued on the next page. Split tall content into multiple rows. The no-orphan finding is not a promise to repair oversized rows or headers.
- `headerRows` always repeats and applies to every cell in those leading rows. The node API has no semantic-but-nonrepeating header, repeated footer, mid-table/replacement header, per-cell header exception, or explicit row/column header association API. Native Typst supports more of these cases than the wrapper exposes.
- Only rectangular, single-span cells are exposed: no `rowspan`, `colspan`, or arbitrary cell coordinates. Widths are even via `width` or fixed via `columnWidths`; these settings are mutually exclusive. Rich-text cell content is not raw Typst source.
- The review verifies PDF text, page assignment, and structure roles. It does not certify PDF/UA conformance, assistive-technology behavior, or all possible nested layouts, fonts, custom page sizes, and oversized inputs. The compiler uses default PDF export options rather than requesting PDF/UA validation.

## Verification

- `npx vitest run --dir tests table.test.ts`: all 9 table tests pass, including the expanded no-orphan controls and headerless tagging check.
- `npm test`: all 152 tests across 8 files pass.
- `npm run typecheck` and `npm run build`: pass.
- `npx biome check tests/table.test.ts shared/table.ts` and `git diff --check`: pass.
- Direct bundled-WASM probes: experimental `pdf.header-cell` is unavailable (also with `TYPST_FEATURES=a11y-extras`) and `table.cell` does not accept `scope`; a 16-case Typst pagination probe varied one/two heading rows, short/wrapped body content, and filler heights of 0, 750, 790, and 812 design units without finding a header-only fragment while body rows remained.

The generated compiler used for verification came from the successful `npm-package` CI artifact for commit [b1294a4](https://github.com/moritzloewenstein/pdf-lib/commit/b1294a42af537b11a0bbc3c9797e9d4860972055) (run [46767275764](https://github.com/moritzloewenstein/pdf-lib/actions/runs/46767275764)), matching this review's starting checkout. No compiler or runtime behavior was changed.

## Sources

- [Typst table reference: accessibility, cells, and headers](https://typst.app/docs/reference/model/table/)
- [Typst PDF header-cell reference](https://typst.app/docs/reference/pdf/header-cell/)
- [Typst PDF module: experimental features and standards](https://typst.app/docs/reference/pdf/)
- [Version-pinned Typst 0.15.1 table implementation and documentation](https://github.com/typst/typst/blob/v0.15.1/crates/typst-library/src/model/table.rs)
- Package implementation: `shared/table.ts`, `typst/table.ts`, `jspdf/Table.ts`, `typst/wasm/src/lib.rs`, and `tests/table.test.ts`.
