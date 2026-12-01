# Review

Your Task is to first look at all items in this file, and then give me an opinion if we should do all that to build a library that supports both engines and is understandable for a web developer that uses the library and generates a layout, or if we should drop the combined api and jspdf, and let the library user just provide ".typ" string and files to render them with small helpers (deltaToTypst etc.) and some default values. this would remove the abstraction but the user or an agent would write .typ code. some changes we made here move the .typ layouting closer to something a web dev would understand if issues occur.
maybe it would be cool to have the two engines so we could keep jspdf for sites where the large wasm binary isnt wanted in the frontend. on the other hand im planning a small pdf rendering service that receives multipart formdata of .typ content and files and returns the pdf, so maybe we dont need to do client side rendering in future projects at all.

## small-medium fixes

1. numbered list: number alignment if numbers reach double digits. do we use typst native numbered lists? https://typst.app/docs/reference/model/enum/. check what jspdf does and imo it should be like this: list markers are inside the area (like now), but if we have a list that reaches double digits there is a larger gap between single digit numbers and the list item start. if possible use typst native features, also for list marker counting etc (should also work if nested with bullets etc.)
2. Renderer setting similar to headings for lists: vertical distance between list items (should also exist for DeltaNode and deltaToTypst), maybe listItemGap, how would you name it (differently for ul and ol)?
3. Where does list item text start if it wraps? i think it should start at the same point as all list item texts of that lists nesting level start.
4. there are some issues with auto generated links that have linebreaks in them, not sure if its the macos pdf viewer. they link only with the part that did not break. investigate that and think about how to fix that
5. verify that in the browser bundle of a project using pdf-lib (e.g. klimaprofit) there is no jspdf if it uses the typst engine (should jspdf and the standard-fonts dep not be optional?) and the reverse
6. do we currently fetch stuff in parallel that is needed for the render? would that speed things up and should we batch it? create a general performance check pdf that is long (like 50 pages) with a lot of layout (text, images, bottom-to-top text, etc.), use unsplash for remote images and measure network and rendering time in both engines

## potentially large reworks

1. margin-collapsing: investigate how to implement this fully in both engines (rate separately for top-bottom collapsing and right-left collapsing)

## large pdf-lib api rework

Goal: Make things more generally available instead of the DeltaNode API which requires Quill Delta Input.

1. add nodes: OrderedList, UnorderedList, ListItem use correct typst native stuff for that
2. think about how we can split the TextNode in something we use for a (possibly richtext) Paragraph and something we use in Heading node, or keep it internal and utilize it in Paragraph and Heading with specific options?
3. add nodes: H1-H6 which auto set headingLevel and use underlying Text Node / API
4. we want to remove the possibility to create differently font sized text that flows in the same line. Paragraph should take the text in a way that still allows richtext styling (different colors, bold, italic, underline, strikethrough, links etc.) in the same free flowing text, but has same lineheight and font-size for the whole paragraph
5. DeltaNode should then just be an API that converts Quill Deltas to the other Nodes we created (basically identical between engines)
6. explicit Table Node, probably also TableRow, TableColumn, TableCell? should match to real a11y table in typst. also think about pagewrapping and header repeat, utilize typst native features
7. remove the Node suffix from classes everywhere (setHeaderNode -> setHeader)

## general library review

1. review which features of the underlying engines exist and we could just wire up in the Nodes. Rank them by usefulness for general pdf rendering (no forms, just outputing a pdf with content). also think about which Nodes we could add for features currently fully missing (e.g. Svg Node) and rank them by usefulness
2. our goal with this library is to stay faithful to browser meanings and implementations of layout options and api surface as long as feasible. check what are obvious deviations, weirdly named options, missing pdf features we could implement. take the previous point (large pdf-lib api rework) into account
3. Review the custom code of each engine: do we implement unnecessary stuff that the engine already supports? could we use more typst features by just translation our api options to the correct typst template options?
4. do we currently have any duplicate code in both engines that could be shared? prefer not implementing the feature ourselves and using an engine native feature instead of implementing it in a shareable way

## Findings and decisions

Scope: keep jsPDF and Typst, keep the shared node-building API, and keep raw Typst rendering. [rework.md](./rework.md) tracks the implementation order and what remains.

### Lists and links

- Typst already uses native `enum` and `list`, which calculate list counters and size the marker track from the widest marker. Start-align numbers so `1.` and `10.` begin at the same position, as requested; the item column and continuation lines remain aligned. jsPDF needs to measure the widest marker in each sibling list before wrapping its text. Nested bullet lists do not reset their parent enumeration. Use `listItemGap` for both kinds, set on a renderer or overridden for an individual block; `deltaToTypst` accepts the same name in points.
- PDF annotation inspection confirms that all rendered lines of a wrapped **explicit** Delta link target the full URL, in both engines. Plain URLs on the node path have no annotation by design, so viewer-generated links are outside library control and can recognize only a fragment. The library cannot confirm macOS Preview behavior from these checks. Use an explicit `link` rather than depending on viewer recognition. Raw Typst keeps native autolinking.

### Bundle isolation and performance baseline

- esbuild's browser metafile, with dynamic chunks followed, showed no jsPDF or standard-fonts inputs reachable from `/typst` or `/typst-util`, and no Typst compiler inputs reachable from `/jspdf`. This used the public package exports, not a Klimaprofit build. Optional peers avoid installing the unused engine, which is separate from tree shaking.
- `npm run benchmark` rendered 50 pages per engine, with six fetched Unsplash URLs and 200 image placements. One local run before the WASM changes: jsPDF 638 ms total, 446 ms network active, 192 ms without an active image request, peak concurrency 6; Typst 909 ms total, 56 ms network active, 852 ms without an active image request, peak concurrency 4. Network timings are variable and overlap rendering; this is a baseline, not a speed ranking. Both renderer caches deduplicated all repeated URLs.
- jsPDF already prepares ordinary top-level nodes and container children in parallel; Delta image measurements were sequential. Typst already batches container children and Delta images; top-level node preparation was sequential. Batch these independent operations, preserving visual order and the sequential section/orientation setup. Different sections, unreached footer/background work, and browser image loading have different timing and were not tested by this benchmark.

### Verification after the rework

- Clean tarball installs rendered PDFs in Node and Chromium from `/jspdf`, `/typst`, and `/typst-util`. Vite production bundle module lists (including dynamic chunks) show neither jsPDF, standard-fonts nor Yoga in the Typst bundles, and no Typst compiler or standalone WASM asset in the jsPDF bundle. Typst installs without the jsPDF peers and renders with both the default WASM URL and the `?url` override. This was a minimal consumer build, not a Klimaprofit deployment.
- The library builds Yoga 3.2.1 directly with Emscripten 4.0.10. Yoga web defaults drive row geometry; fixed child widths intentionally do not flex-shrink and columns still use PDF normal flow. The Rust bridge uses Typst 0.15.1 and ships a 24.34 MB compiler (8.29 MB gzip); `/jspdf` embeds about 58 KB of base64 for Yoga instead. Neither engine needs the other's assets to render.
- On a second local 50-page run, jsPDF took 270 ms total (153 ms with an image request active, 117 ms without), and Typst took 784 ms (41 ms active, 743 ms without). Both fetched six unique images with peak concurrency six. The network differed from the baseline; these numbers do not isolate the speedup from any one code change.
- PDF regressions confirm repeated headers, intact rows, native Typst `Table`/`TR`/`TH`/`TD` tags, ordered-list alignment and spacing, and full destinations on explicit wrapped links. The jsPDF tables are untagged. Oversized unbreakable rows are rejected by jsPDF and may clip in Typst; split those into smaller rows.

### Margin collapse and web semantics

- **Vertical block margins: high value, high effort** for browser parity. Implement at the flow boundary, not in Yoga: collect adjoining margins and collapse the largest positive plus the most negative. Collapse siblings; let first/last child margins escape a normal-flow parent only when the corresponding edge has no border/padding and the applicable height/min-height/formatting-context rules permit it. Empty blocks can join a chain across both edges. Keep these separate from flex item margins and explicit gaps. For PDFs, define a fragmentation policy (normally discard adjoining margins at automatic page breaks) and use the same collapsed heights in page measurement and painting. Typst weak spacing can discard a synthesized gap at a page boundary, but does not implement signed CSS collapse or barrier detection. The existing Typst adapter explicitly adds adjacent margins; jsPDF includes them in measured heights. Do not change either behavior without defining and testing the fragmentation contract.
- **Horizontal margin collapsing: not a CSS feature.** Add left/right margins as ordinary box spacing if needed; do not collapse them. Yoga web defaults are flex defaults, not a browser block-flow implementation.
- Highest-priority web naming fixes after the class rename: provide directional padding/margins instead of `paddingX`/`paddingY` alone; move to logical `inline`/`block` alignment where possible; clarify that `columnGap` is a minimum when distributing extra space; separate font, line height, and orientation from box settings; replace boolean fragmentation flags with documented equivalents of `break-before`, `break-after`, and `break-inside`. The mixed use of design units, millimeters, and points is a bigger source of mistakes than any individual field name. Preserve exact units until an explicitly versioned migration.

### Native-feature priority

1. **High:** Use Typst headings, lists, tables with repeating headers, link annotations, image alt text and document metadata directly. Add document title/author/language options and test bookmarks and PDF tagging. jsPDF can emit metadata, outlines, links and destinations; do not promise equivalent accessibility tagging.
2. **High:** Treat SVG as an image source rather than a separate layout primitive unless it needs a distinct public API. Typst image supports SVG natively; evaluate jsPDF browser SVG vector support separately from Node support and do not silently rasterize.
3. **Medium:** Add figure/caption and cross-reference semantics (Typst `figure`, `ref` and `outline`) plus rules/separators and a first-class page break. Use explicit destinations and generated outlines on jsPDF where practical.
4. **Lower / engine-specific:** Typst math, citations, footnotes and multicolumn prose are valuable but have no simple jsPDF equivalent. Keep them available through raw Typst until there is a clear shared contract. PDF/A and PDF/UA should be explicit modes and verified with validators, not inferred from the presence of tags.

Prefer native layout and tagging for Typst: let the compiler own shaping, numbered lists, native tables, repeated headers and page flow. Keep custom Typst code for compatibility where a wrapper must teach it about legacy row wrapping, document decoration or design units. jsPDF needs custom drawing, text fallback and page fragmentation even with Yoga. Shared code should own Delta parsing, heading styles, color and link normalization, and semantic input models. Asset acquisition/image sizing and box defaults are the next plausible deduplication targets; keep template/code generation separate from PDF-coordinate painting.
