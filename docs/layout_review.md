# Layout nodes review

> This review describes the original layout API. The current `breakInside` policy and render diagnostics are documented in the [README](../README.md#layout-and-render-diagnostics).

Keep `Row` and `Column` as useful layout concepts, but consolidate their `Splittable*` variants behind an explicit fragmentation option in a future version. First define and enforce overflow behavior: today an unsplittable node is not a guarantee that its contents fit on a page.

This is a review, not an API implementation. It answers the **Layout Nodes Review** questions from the supplied task attachment. Source baseline: commit `b1294a4`; reviewed on 2026-12-02. The historical `review.md` and `rework.md` were read before their planned removal. Their decisions to keep both engines, keep normal-flow columns, and limit margin collapse to nonnegative vertical siblings inform this recommendation.

## Are Row, SplittableRow, Column, and SplittableColumn needed?

**Two layout concepts are useful; four public classes are not essential.** A row groups adjacent boxes, and a column groups stacked content with shared padding, background, border, and width. Both are understandable to a web developer, even though neither is currently a complete CSS flex container.

| Class              | Current jsPDF behavior                                                                                                 | Current Typst behavior                                                                             | User value                                                                                                  |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `Row`              | Measures children; uses Yoga for horizontal offsets and optional horizontal wrap; paints without child page splitting. | Emits an unbreakable block containing a native grid.                                               | Useful for a compact group that should move intact.                                                         |
| `SplittableRow`    | Calls child splitters and builds continuation rows with placeholders for finished columns.                             | Makes the outer block breakable and a grid cell breakable only when its child is also splittable.  | Useful for long side-by-side content, but has the most complicated fragmentation contract.                  |
| `Column`           | Sums child heights and collapsed sibling gaps, then paints all children as one box.                                    | Emits an unbreakable block containing vertical content.                                            | Useful for a card, address, signature, or other keep-together group.                                        |
| `SplittableColumn` | Distributes children and eligible child fragments over pages; handles explicit breaks and keep-with-next.              | Emits breakable flow; extracts explicit page-break fragments, leaving natural pagination to Typst. | Useful for a styled multi-page section. A column used only to stack top-level content is often unnecessary. |

`Row.wrap` means wrapping items onto additional horizontal layout lines, not splitting across PDF pages. A `Row` can wrap horizontally and still be indivisible across pages. This distinction must survive any class consolidation.

Plain `Row`/`Column` prevent their descendants from splitting across pages **as part of that group**, even if a descendant is normally splittable. Conversely, making a parent splittable does not require all of its children to split: an indivisible card inside a long section should move intact. The Typst grid explicitly combines parent and child eligibility; jsPDF's row splitter does not provide a strict fit guarantee for indivisible children.

Sources: [`jspdf/Row.ts`](../jspdf/Row.ts), [`jspdf/Column.ts`](../jspdf/Column.ts), [`jspdf/SplittableRow.ts`](../jspdf/SplittableRow.ts), [`jspdf/SplittableColumn.ts`](../jspdf/SplittableColumn.ts), and the corresponding classes in [`typst/nodes.ts`](../typst/nodes.ts).

## Does an unsplittable group save page-breaking calculations?

**It avoids recursive fragment generation, not all layout or pagination calculations.** The containing page flow must still measure the entire group, account for the current page's remaining body area, and decide whether to move it to a fresh page.

For jsPDF, `Row.render()` and `Column.render()` invoke child `render()`, not child `split()`. A nested `SplittableColumn` is not split merely because its class permits splitting. The top-level renderer invokes a node's splitter only for overflow or the supported explicit-break case. Ordinary groups therefore already avoid descendant page-fragment calculations in this path.

They still need font preparation, text line wrapping, image dimensions, box heights, horizontal row layout, and sibling gaps. These are necessary to know whether the group fits and where to draw it. Grouping also adds container height aggregation; it is not evidence of a net performance win. No timing comparison of grouped and ungrouped documents was run.

For Typst, the wrapper primarily emits `block(breakable: false)` and appropriate grid-cell flags. Typst still lays out and measures the content and chooses a placement region. The public `split()` compatibility method returns `[this]`; it is not the compiler's fragmentation implementation. Some rendering paths also compile measurement documents for decorations and unknown custom body content. An unbreakable group is not a bypass of that work.

### The requested fit error is missing in ordinary flow

The desirable contract would be: **move an indivisible box to a fresh body region when necessary, then throw if it still cannot fit, including descendants that exceed its content width.** That is a proposed contract, not today's behavior.

- `jspdf/Renderer.ts` explicitly preserves overflow for an indivisible node taller than a page and places it once. There is no general ordinary-flow width rejection.
- `SplittableRow.split()` logs `Node is not splittable. Pushing anyway.` for an oversized indivisible child, rather than throwing. `SplittableColumn` can likewise place an oversized indivisible child after moving to a fresh fragment.
- Typst's ordinary block generation contains no universal overflow assertion. `breakable: false` is a fragmentation instruction, not a strict width/height validator. Fixed-height blocks do not by themselves prove their ink fits.
- Both renderers have stronger checks for explicit `addPage(...)` content. These check the aggregate height and a root width condition, not every descendant's actual painted bounds. jsPDF tables also reject an oversized row. Neither exception establishes a general container guarantee.

In particular, a narrow parent does not constrain a wider numeric child in either engine. The reviewed Typst source emits a 130-unit child inside a 100-unit column, and a 130-unit grid track inside a 100-unit row, without adding a guard.

For a future strict mode, validate against the **fresh body rectangle**, after page insets, headers, footers, ancestor padding, and applicable borders. Reject content wider than its container even if it remains within the physical page. Validate intrinsic content as well as the declared `fixedHeight`: otherwise a short declared box can conceal overflowing text. Whether fixed-height content clips or errors needs an explicit policy; silent truncation should not become the accidental default.

Do not blindly validate children against the _current_ remaining page height: a valid unsplittable group may simply need the next page. Keep-with-next constraints and explicit breaks also need a documented priority. A forced break inside a strictly indivisible group should be rejected or explicitly documented as suppressed, not silently interpreted differently by each engine.

## SplittableText versus Text

**Use one `Text` concept with the same fragmentation policy.** The existing distinction is pagination, not whether text wraps into lines.

- jsPDF `Text` prepares wrapped lines and paints them; `SplittableText` divides those lines into new `Text` fragments when requested. Plain `Text` is still multiline and can exceed a page.
- Typst `Text` emits native paragraph content; `SplittableText` changes its `splittable` getter, so the generated outer block can break. It does not pre-wrap text in JavaScript.
- `Paragraph`, `Delta`, and list nodes already use splittable rich-content flow. Consolidating only the old text classes without explaining those nodes would leave users with inconsistent break controls.
- `Heading` currently extends `Text`, so keep headings intact by default. Keeping a heading with the next block is a separate concern from splitting the heading itself.

Line splitting is not equally capable in both backends. jsPDF's `SplittableText` uses a custom line-height loop, and rotated bottom-to-top text has a different geometric reading axis. Do not promise rotated-text fragmentation or widow/orphan control merely by renaming the classes; those need specific validation and, where unsupported, a clear error or documented limitation.

Sources: [`jspdf/Text.ts`](../jspdf/Text.ts), [`jspdf/SplittableText.ts`](../jspdf/SplittableText.ts), [`jspdf/Delta.ts`](../jspdf/Delta.ts), and `Text`/`RichTextFlow` in [`typst/nodes.ts`](../typst/nodes.ts).

## Can one option replace the variants?

**Yes. Recommend `breakInside: 'auto' | 'avoid'`, with precisely documented PDF behavior.** It uses the browser's property name and leaves room for future break policies. `neverSplit` is an absolute-sounding negative boolean and does not explain what happens when keeping content intact is impossible. `splittable` also exposes an implementation capability rather than the author's preference.

The important qualification is that CSS `break-inside: avoid` is a preference that a browser may relax to make progress. If this library adopts the requested strict error, document that `avoid` is deliberately stronger here: move intact or fail, never silently split or overflow. Do not advertise full CSS fragmentation compatibility. A positive `breakable` boolean is a reasonable alternative if avoiding that semantic deviation matters more than CSS naming, but it still needs the same fit/error contract.

Suggested future API, **not currently supported**:

```ts
new Column(renderer, { breakInside: 'auto' }); // styled multi-page section
new Column(renderer, { breakInside: 'avoid' }); // card: move intact or fail
new Row(renderer, { wrap: true, breakInside: 'avoid' });
new Text(renderer, 'Long prose', { breakInside: 'auto' });
```

The policy must control both page flow and native Typst `block`/`grid.cell` breakability. It must not just toggle the base `Node.splittable` flag while leaving splitter dispatch and `instanceof SplittableColumn` branches unchanged. Existing `dontBreakAfter` is keep-with-next, `breakPageAfter` is a forced following break, and `Row.wrap` is horizontal line wrapping; none is replaced by `breakInside`.

### Consolidate without silently changing existing documents

1. Implement and verify overflow detection and fragmentation precedence separately from class naming. Do not hide stricter errors in a supposedly behavior-preserving refactor.
2. Put the real fragmentation implementation on each surviving class. Preserve existing defaults for existing call sites: plain `Row`, `Column`, and `Text` currently mean intact; legacy `Splittable*` constructors must explicitly select `auto` during a deprecation window.
3. Apply the option consistently to rich text, lists, and tables where meaningful. `auto` permits only supported break opportunities; it is not permission to cut images, glyphs, or intact table rows arbitrarily. `avoid` on a parent suppresses descendant natural fragmentation without mutating child settings.
4. In a deliberate major-version API change, consider `auto` as the default for ordinary prose and vertical sections, and `avoid` for compact rows and headings. Announce those defaults separately; changing them can repaginate existing documents.

Before implementation is considered complete, exercise both backends with: exact-fit and just-over-height groups; a group that fits a fresh page but not the current remainder; a too-wide descendant in an apparently fitting parent; nested avoid/auto policies; mixed-height row continuations; empty nodes and forced breaks; keep-with-next chains; wrapping rows; headers/footers; and horizontal versus rotated text. Use extracted page counts and content positions, not only successful PDF creation.

## Evidence and limits

- Read the implementation paths linked above, `shared/types.ts`, the renderer flow in both backends, and historical `review.md`/`rework.md`.
- Ran `node .amp/in/orb-backup/layout-probes.ts` against unchanged library code. Oversized ordinary jsPDF `Row` and `Column` with 400 mm measured height each produced **one page, no error**. A 180-line plain `Text` measured approximately 880.757 mm and also produced **one page, no error**. These establish absence of rejection, not visible preservation of off-page content.
- The same probe instrumented child `split()` methods: direct painting of ordinary jsPDF rows/columns made zero child split calls. Typst source generation also made zero child split calls and emitted unbreakable outer blocks. This supports the control-flow finding; it is not a performance benchmark.
- `npx vitest run --dir tests yoga-layout.test.ts`: **2 tests passed**, covering fractional offsets, surplus-space distribution, minimum gaps, oversized items, and wrap lines. This is a narrow existing check, not full PDF regression coverage.
- This checkout has `typst/wasm/pkg/compiler.d.ts` but no `compiler_bg.wasm` or generated compiler JavaScript. Typst findings here are source-level and generated-source checks, not a fresh Typst PDF render. Historical regression claims were read as context, not rerun or presented as new proof.
- Local Git history begins with an initial import already containing Yoga and both engines. It does not establish a measured performance change from the earlier custom engine.

For the engine-level tradeoffs, see [Layout engine review](./layout_engine_review.md).
