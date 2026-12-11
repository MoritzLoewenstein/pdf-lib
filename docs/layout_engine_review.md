# Layout engine review

Keep Yoga for the current jsPDF row contract and keep Typst's native paged layout. Taffy is a credible candidate if CSS Grid and broader CSS box layout become product requirements, but replacing Yoga only for today's fixed-width rows would add browser weight without removing our pagination work. Do not replace `typst-layout` with Taffy.

This review answers every question in the supplied **Yoga Layout Engine Review** section; it makes no library changes. Source baseline: commit `b1294a4`, reviewed on 2026-12-02. Historical `review.md` and `rework.md` were read while present. They deliberately keep both backends, native Typst text/page flow, explicit fixed child widths in rows, and custom PDF normal-flow columns.

## 1. Yoga: current use is a small part of Flexbox

### What it owns today

The entire exposed bridge is `layoutRow(width, gap, spaceBetween, wrap, widths)`. [`yoga/layout.ts`](../yoga/layout.ts) passes fixed child widths to [`yoga/bridge.cpp`](../yoga/bridge.cpp) and returns each child's horizontal `left` offset and wrap-line index.

The C++ bridge uses Yoga 3.2.1 with web defaults, LTR direction, a row flex direction, `align-items: flex-start`, `flex-wrap` on/off, `justify-content: space-between` or `flex-start`, and a column gap. It explicitly disables child flex shrink and pixel rounding. All children are width-only boxes; the bridge receives no text, child heights, intrinsic measurement callbacks, margins, or nested trees.

[`jspdf/Row.ts`](../jspdf/Row.ts) uses this twice for different purposes: `wrap()` asks for line membership, and `render()` asks for horizontal offsets within each row. JavaScript still creates per-line row boxes, calculates their heights, stacks them vertically, applies padding, implements `fillHeight`, and paints children. It allocates and frees a new Yoga tree per bridge call; it does not preserve an incremental tree between renders. [`jspdf/Column.ts`](../jspdf/Column.ts) does not use Yoga at all. The Typst entry points do not import this bridge.

**This is not a general CSS layout tree.** Setting Yoga's web defaults does not make numeric widths percentages, enable font inheritance, implement CSS inline layout, or make `Column` a browser flex column. Fixed widths intentionally do not shrink under negative free space.

### What improved, and what new features are actually exposed?

The public row surface remains very small: two justification values, a minimum gap, optional horizontal wrapping, and fixed child widths. It exposes no flex growth, shrink, basis, cross-axis alignment, reversal, RTL direction, or CSS Grid. Therefore there is **no demonstrated new public layout feature from the Yoga integration alone** in the available history.

The concrete benefit is delegating horizontal free-space distribution and line packing to a maintained Flexbox implementation rather than maintaining those calculations locally. Existing tests establish that fractional widths are retained, a minimum gap survives overflow, only surplus space is distributed, and oversized items occupy identifiable wrap lines. The bridge uses the pinned core's internal line index because width-only boxes have zero height and therefore cannot reliably identify wrap lines by their top offsets; that internal API is an upgrade-maintenance cost.

The historical notes say the migration preserved existing layout and PDF pagination. Local Git history starts with an import already containing Yoga, so the pre-Yoga implementation is unavailable for a direct diff or execution comparison. There is no controlled before/after layout benchmark here, and the historical network-heavy 50-page timings cannot isolate a Yoga improvement. A claim that Yoga made this library faster would be unsupported.

### Which layout features must remain ours?

Yoga solves box layout within a region; it is not a paged-document formatter, text shaper, or PDF painter. Even a broader bridge would leave these responsibilities:

- Page-body geometry, orientation changes, reserved headers/footers, page numbering, explicit page sections, and last-page decoration.
- Breaking long text, columns, rows, lists, and tables into page fragments; repeatable table headers; keep-with-next and forced-break precedence; avoiding clipping or rejecting an impossible fit.
- Text shaping/measurement and line wrapping supplied by the text backend. Yoga can request a measured leaf size but does not calculate the lines or draw glyphs.
- Acquiring fonts/images, determining intrinsic image size, and converting our design units to PDF units.
- Drawing borders, backgrounds, links, and text into jsPDF; PDF metadata, semantic tagging, and reading order.
- The library's nonnegative sibling margin-collapse policy in ordinary vertical body flow. CSS flex item margins do not collapse, so moving those columns wholesale to Flexbox would change their meaning rather than replace equivalent code.

See [Layout nodes review](./layout_review.md) for the verified ordinary-flow overflow gap. Neither Yoga nor a class called `Row` guarantees that an indivisible child fits on a PDF page.

### Could we use Yoga for enough more to justify it?

**Yes, if richer one-dimensional layouts are genuinely useful.** In priority order, ignoring Typst compatibility as requested:

1. **Expose the rest of useful row alignment:** center/end, space-around/space-evenly, align-items/align-self, row gaps, reverse direction, and RTL geometry. This enables well-aligned metric cards, signature rows, image/text cards, and wrapped label groups. Baseline alignment requires real text baselines, not just height estimates.
2. **Add flexible sizing:** grow/shrink/basis, min/max dimensions, percentages, and aspect ratios for responsive report sections. This requires a real tree plus leaf measurement/re-measurement at the final width; simply letting Yoga shrink a box after jsPDF has wrapped its text will produce wrong heights.
3. **Offer explicit flex columns or bounded page panels:** vertical space distribution, bottom-aligned actions, and nested dashboard panels. Keep ordinary paged `Column` flow separate so its margin and fragmentation contract does not silently become Flexbox.
4. **Add bounded positioned layouts:** absolute children and overlays for badges or page-local annotations, while retaining semantic content order independently of visual positions.

These are candidates, not features available merely by extending `RowSettings`. They require exposing dimensions, offsets, and style fields through the bridge; ownership of final text/image measurement; and overflow/fragmentation validation. CSS Grid is not a Yoga feature; do not build a custom grid algorithm on top just to preserve the dependency.

For the present narrow use, keep the working bridge rather than expanding the API to justify a sunk cost. If product needs remain limited to fixed-width rows indefinitely, its build/upgrade cost can be revisited separately with equivalent regression coverage.

## 2. Typst: web-like authoring is feasible, browser-equivalent layout is not

### Reconsidering the earlier reservations

The precise earlier conversation about reservations is not preserved in the reviewed source history. The following are current technical reservations, grounded in the implementation, rather than an attributed quotation of that discussion.

Typst is a typesetter designed around content, paragraphs, blocks, tracks, and paged regions. A browser combines inline formatting, block flow, Flexbox, Grid, intrinsic sizing, a cascade, and fragmentation. Familiar property names can map a useful subset of those concepts, but cannot make their full sizing and breaking rules identical.

- **A grid is not Flexbox.** Our Typst rows are native grids with fixed/auto content tracks and flexible spacer tracks. This supports common row layouts, but it is not flex-basis/grow/shrink negotiation or browser min-content behavior. Our current Yoga bridge also disables shrink, so jsPDF is only a subset too.
- **Horizontal wrapping is custom policy in both backends.** Typst's `Row.wrap()` packs children using JavaScript `node.width` values; it does not ask a browser or Typst to flex-wrap them. Fit-content text widths are estimates here, so a wrap decision can disagree with the compiler's real shaped content.
- **Paragraph metrics differ.** Typst performs native shaping, line breaking, justification, and language-aware hyphenation. jsPDF's plain text and rich-text paths use different custom/backend measurements and line splitting. Fonts and equal nominal font sizes do not imply equal lines, heights, or page counts.
- **Margin and unit semantics are library-defined.** The wrapper emits maximum sibling gaps as weak vertical space; it does not implement the complete CSS adjoining-margin algorithm. Numeric layout sizes use historical design-unit conversion, while some measured/fixed heights use millimeters. The API is not CSS pixels or a CSS box-sizing model.
- **Page fragmentation differs.** Typst can natively fragment blocks and grid cells over page regions. jsPDF needs explicit fragment nodes and coordinate painting. Forced breaks, equal-height row backgrounds, keep-with-next, and fixed-height content require deliberate cross-backend policy rather than coincidentally matching names.
- **Native semantics are an advantage to retain.** Headings, lists, tables, and links can remain real Typst elements with PDF semantics. Turning everything into positioned rectangles would sacrifice much of the reason to use Typst.

The practical goal should be documented browser-inspired intent, not pixel-identical browser or cross-backend output. Neither backend currently fulfills the latter contract.

### How much do we calculate ourselves?

**Ordinary Typst body content is generated declaratively, not pre-positioned node by node.** The wrapper does meaningful compatibility work, but native Typst still owns final text shaping, track sizing, line positions, natural page breaks, and PDF output.

| Responsibility                                               | Current owner and mechanism                                                                                                                          |
| ------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| Widths, padding, borders, backgrounds, minimum/fixed heights | Wrapper translates settings into `block`, `grid`, cell style, and length expressions; Typst resolves the resulting layout.                           |
| Space-between row positioning                                | Wrapper inserts `1fr` spacer tracks; Typst distributes the remaining space.                                                                          |
| Wrap-line membership                                         | Wrapper greedily groups children by their JavaScript widths before emitting per-line grids.                                                          |
| Vertical sibling margins                                     | Wrapper computes `max(previous.bottom, next.top)` and emits weak gaps; Typst discards weak space at page/flow boundaries.                            |
| Explicit breaks inside splittable columns                    | Wrapper makes source fragments and inserts weak page breaks; Typst handles natural overflow between them.                                            |
| Text, rich text, lists, tables                               | Wrapper emits native content and compatibility styling; Typst measures and paginates it. Tables are native tables, not our coordinate grid painting. |
| Header/footer reservations                                   | Wrapper compiles Typst `measure(...)` queries when a height was not supplied, then uses the result to reserve page margins.                          |
| Custom body emptiness                                        | Wrapper measures nodes whose content presence is unknown and suppresses zero-height flow boxes. This is not general full-body pre-positioning.       |
| Explicit `addPage` fit check                                 | Generated Typst measures content and panics on oversized aggregate height or the checked root width. It is not a recursive painted-bounds validator. |
| Footer callback with total page count                        | Wrapper obtains laid-out page information and compiles again with generated footer content.                                                          |
| Coordinate compatibility hooks                               | `render(x, y)`/`placeNode` are supported for page decorations, using `move`; ordinary body absolute placement is rejected.                           |

The synchronous `Text.width`, `Text.height`, and renderer `getTextWidth`/`getTextHeight` methods are compatibility estimates, not authoritative Typst layout results. In particular `getTextWidth` uses character count × font size × 0.53 rather than shaped glyph advances. They matter for JavaScript wrap decisions and callers, but do not mean all body glyph positions are calculated in JavaScript.

The implementation boundary is visible in [`typst/nodes.ts`](../typst/nodes.ts), [`typst/renderer.ts`](../typst/renderer.ts), [`typst/delta-to-typst.ts`](../typst/delta-to-typst.ts), and [`typst/table.ts`](../typst/table.ts). The Rust bridge calls `typst::compile::<PagedDocument>` and exports or queries the laid-out document in [`typst/wasm/src/lib.rs`](../typst/wasm/src/lib.rs).

### Does .typ lack space-between?

**It lacks a CSS property with that name, not the ability to distribute remaining space.** Native fractional tracks, fractional spacing, alignment, grids, and stacks cover many comparable compositions. Our existing row generator already implements space-between using `1fr` spacer columns between content columns and half-sized gutters around those spacers to preserve the minimum gap.

This translation does not make a grid into a complete flex algorithm, especially for intrinsic sizing, shrinking, wrapping, and overflow. However, the absence of `justify-content: space-between` syntax is not a reason to replace the compiler's layout engine. See the [Typst grid track documentation](https://typst.app/docs/reference/layout/grid/#sizing-the-tracks) and our `Row.content()` implementation.

## 3. taffy-layout: broader CSS box layout at a measurable cost

### Package identity and browser cost

The package examined is [`taffy-layout@4.1.1`](https://registry.npmjs.org/taffy-layout/4.1.1), the npm WebAssembly bindings maintained at [ByteLandTechnology/taffy-layout](https://github.com/ByteLandTechnology/taffy-layout). It is distinct from the Rust [DioxusLabs/taffy](https://github.com/DioxusLabs/taffy) crate it wraps. The v4.1.1 binding source declares Taffy `0.16.1` with Flexbox, Grid, block, and float layout features. Use the published package version as the size reference; search-engine npm snapshots returned older versions.

Measured from the downloaded npm tarball, with gzip level 9 applied independently to each file:

| Asset                                       | Raw bytes | Gzip-9 bytes |
| ------------------------------------------- | --------: | -----------: |
| `taffy-layout@4.1.1/pkg/taffy_wasm_bg.wasm` |   647,359 |      229,160 |
| `taffy-layout@4.1.1/pkg/taffy_wasm.js`      |   150,759 |       25,277 |
| `taffy-layout@4.1.1/dist/index.js`          |     1,785 |          765 |
| Current embedded Yoga, decoded WASM only    |    43,849 |       20,941 |

The Taffy WASM alone is approximately **632.2 KiB raw / 223.8 KiB gzip**. The published tgz is 284,684 bytes and the complete package is 957,889 bytes unpacked; neither is the browser WASM transfer size. JavaScript glue is additional, and bundling/minification/tree-shaking/compression can change its delivered size. Yoga is embedded as 58,468 base64 characters, so its raw-WASM row is not its full shipped JavaScript cost either.

These are artifact sizes, not browser download or initialization timings. Runtime memory and layout latency were not benchmarked. The loader uses an asynchronous initialization API and attempts Node `fs` before falling back to web initialization; an integration must verify the actual bundler's treatment of that dynamic import, WASM asset URL, caching, CSP, and supported browsers. The binding also uses BigInt node IDs and requires appropriate JS/WASM interop and reference-type support. Do not infer browser support merely from generic WebAssembly availability.

### Does it fulfill browser-style layout needs?

**For CSS box geometry, substantially more than the current bridge; for browser-style document rendering, no, not on its own.** The published declarations expose Flexbox and Grid, block/flow-root layout with floats, percentage dimensions, min/max constraints, box sizing, positioning, directions, alignment, intrinsic measurement inputs, and grid placement/tracks. CSS Grid is the clearest new capability relative to Yoga.

Taffy does not supply a DOM, CSS parsing/cascade, font loading, inline rich-text shaping, image decoding, painting, PDF tagging, or the PDF page-fragment policy this library needs. Its computed output is a box tree within available space, not pages of text fragments. A maximum-content-height document followed by slicing every page-height interval would cut lines, rows, and decoration; it is not a pagination solution.

The measurement boundary is especially important. `computeLayoutWithMeasure()` accepts synchronous leaf measurement callbacks. The v4.1.1 declarations say callback exceptions and invalid values become a zero measurement, and callbacks receive an owned style copy that must be freed. Our adapter would need to record and rethrow measurement failures after layout, manage the returned allocations, and invalidate measurement caches when content changes. A successful layout call alone would not prove valid text measurements.

The published APIs and upstream CSS claims establish suitability for investigation, not full browser conformance for this library's fonts, writing modes, overflow policies, or page breaks. Those require targeted fixtures against browser reference geometry at a specified viewport and scale.

### Could it replace Yoga, and what would it buy?

**Technically yes, but not as a useful drop-in upgrade for only the current five-argument row function.** For today's fixed widths, LTR layout, gap, wrapping, and two justification values, Taffy would largely duplicate existing behavior with a larger full-package payload and new loader/FFI work.

It becomes attractive if the goal is a genuine CSS-oriented layout tree with Grid plus Flexbox and block formatting. The advantages would be native grid track sizing/placement, a wider common CSS sizing model, and the possibility of sharing the Rust engine with a future Rust-side integration. Yoga already supports most of the proposed additional Flexbox features; switching engines is not required just to add center alignment or flex growth.

Costs include mapping the public node tree/styles, supplying width-sensitive text measurements, rewrapping after flex/grid width resolution, replacing row wrapping assumptions, managing WASM objects, and preserving units and PDF fragmentation. A custom, feature-restricted Taffy build might shrink the payload, but that is unmeasured and should not be conflated with the npm artifact above. There is no local Taffy-vs-Yoga PDF performance benchmark or migration implementation in this review.

Recommendation: retain Yoga now. If CSS Grid becomes a requirement, prototype Taffy on bounded jsPDF panels first, compare geometry against a browser, and only then evaluate replacing rather than adding a second general box engine to the jsPDF bundle.

### Could Taffy be combined with Typst?

**Yes, at a deliberately bounded container boundary; it is not a free route to browser-equivalent paged Typst.** Useful candidates are a fixed report dashboard, cover panel, or image/text card that needs real flex/grid sizing while Typst still handles each text leaf and surrounding document semantics.

The least invasive integration would be opt-in: let Taffy determine final box widths/heights and page-local positions for one bounded, indivisible panel, then emit native Typst content constrained and placed within that panel. Validate that it fits the page body, keep content in logical reading order, and leave prose, lists, and tables outside it in native Typst flow. The current public body-coordinate hook rejects absolute drawing, so this needs a supported source-generating container, not calls to `render(x, y)` on arbitrary body nodes.

Text measurement is the hard boundary. Our Typst compiler is asynchronous from JavaScript, whereas the npm Taffy callback is synchronous. A callback cannot simply await a Typst compile. Measuring once at an estimated width is insufficient because flex shrink, grid tracks, and min/max-content negotiation can ask for several widths with different wrapped heights.

A JavaScript prototype would need cached/batched Typst measurements at requested widths with an outer layout/measurement iteration, stable convergence criteria, and a failure policy. Embedding the Rust Taffy crate in our existing compiler could avoid a second WASM payload and JS round trips, but would require a real adapter to Typst's measurement/layout internals and their region context. Neither approach is currently implemented or proven. Reusing our character-count estimate would undermine the reason to keep Typst's real text layout.

Do not initially support such a panel splitting across pages. General splitting would need a joint algorithm for line/row break opportunities, repeated decoration, remaining page space, and semantic order. At that point this becomes a new paged layout engine rather than an adapter.

### Should we swap typst-layout for our own crate?

**No. `typst-layout` is not an interchangeable rectangle-layout backend.** Our pinned Typst 0.15.1 compile path produces a `PagedDocument` used by PDF export and introspection. Its layout implementation works with Typst content, styles, frames, regions, and paged-document constructs; Taffy consumes CSS-like box styles and measured leaves. Matching a dependency name does not bridge these contracts.

A replacement would have to preserve or reimplement paragraphs, shaping interfaces, native tables/lists, page fragmentation, footnotes, introspection, and the frame/semantic output expected by the rest of Typst. It would also be a continuing upstream-fork obligation. Taffy does not provide those missing contracts, and swapping the crate would not automatically add CSS properties to the `.typ` language or existing element definitions.

If native Typst compositions prove insufficient for a specific bounded layout, add a focused wrapper or an experimental Rust-side element/layout adapter while leaving standard Typst layout intact. Prefer native fractional tracks and alignment whenever they already express the requested intent. A whole-crate replacement is disproportionate to either `space-between` or the present node API.

## Evidence, reproducibility, and caveats

- Read current node/renderer implementations, the complete Yoga bridge and build script, Typst's Rust entry point and pinned dependencies, existing Yoga tests, and historical `review.md`/`rework.md`.
- `npx vitest run --dir tests yoga-layout.test.ts`: **2 tests passed**. These exercise the current narrow row contract, not general CSS or pagination conformance.
- `node .amp/in/orb-backup/layout-probes.ts`: oversized ordinary jsPDF rows/columns/text generated a single PDF page without rejection; direct unsplittable container painting/source generation did not call child splitters. See the companion review for the exact cases.
- Retrieved package identity with `npm view taffy-layout version dist --json`, then `npm pack taffy-layout@4.1.1 --pack-destination .amp/in/orb-backup/taffy-package --json`. Tarball SHA-1 reported by npm: `2a7b15ec1d28b2ce7924f0a8227e12efc3375b7a`. Extracted the package, read its entry-point loader and generated TypeScript declarations, and measured raw file lengths plus `node:zlib.gzipSync(bytes, { level: 9 })` lengths. Yoga bytes were decoded from `yoga/wasm.ts`. No package dependency or lockfile was changed.
- Binding-version source: [v4.1.1 Cargo.toml](https://github.com/ByteLandTechnology/taffy-layout/blob/v4.1.1/Cargo.toml). Upstream scope: [Taffy README](https://github.com/DioxusLabs/taffy#readme). Typst native composition: [grid](https://typst.app/docs/reference/layout/grid/) and [block](https://typst.app/docs/reference/layout/block/). Package bytes/declarations were the primary source for version-sensitive npm claims; live upstream documentation may evolve.
- No new browser compatibility run, Taffy integration, speed comparison, or full PDF regression run was performed. This checkout lacks the generated Typst compiler JavaScript and `compiler_bg.wasm`; Typst findings were checked in source and generated `.typ`, not newly rendered PDFs. The recommendations above are explicitly future work.
