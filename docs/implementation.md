# Manual implementation inventory

jsPDF needs custom text flow and document pagination even with Yoga; Typst delegates most typesetting to its compiler but retains compatibility algorithms in the node adapter.

This inventory includes a feature when at least one backend implements an algorithm or document policy beyond passing options to a dependency. It is not a list of everything the dependencies could support, nor a promise of pixel parity.

**Status** rates the currently supported behavior. **Implementation** distinguishes manual code, native dependencies, and hybrids. **Issues** records known limits and missing verification; a feature may work for the advertised contract without matching web layout or the other engine pixel for pixel.

Evidence links point to implementation files and tests. Mock-based unit tests establish adapter behavior; PDF integration/regression tests inspect emitted text, geometry, annotations, or structure. Both backends' integration tests ran with the generated Typst compiler restored from a matching CI build.

Dependency boundaries matter:

- [Yoga](../yoga/layout.ts) and its [C++ bridge](../yoga/bridge.cpp) implement jsPDF row horizontal offsets, wrapping, minimum column gaps, and space distribution. They do **not** measure text, lay out columns vertically, paint PDF boxes, or paginate documents. Web defaults are enabled, point rounding is disabled, and child flex-shrink is explicitly zero.
- [`@pdf-lib/standard-fonts`](../jspdf/Delta.ts) supplies AFM glyph widths, font bounds, and underline metrics for standard fonts. The repository consumes those metrics; it does not invent or regenerate them and the dependency does not provide a rich-text layout engine.
- [jsPDF](../package.json) provides text measurement/wrapping, text transforms and alignment, image embedding, annotations, and graphics primitives. A call to `doc.text`, `doc.line`, or `doc.link` is not by itself a custom typesetting algorithm.
- [Typst 0.15.1](../typst/wasm/Cargo.toml) provides shaping, line breaking, hyphenation, lists, tables, page layout, and PDF export. The [Rust bridge](../typst/wasm/src/lib.rs) supplies an in-memory `World`, virtual files, fonts, diagnostics, and metadata queries; it is compiler integration, not a replacement typesetter.

Pure option mappings such as font color/weight, title and author metadata, ordinary horizontal center/right alignment, native PDF export, and fixed-size image embedding are not separate entries. Native heading/table tags and image alternative text are called out below where they distinguish the implementations; their presence is not PDF/UA certification. Unexposed features such as footnotes, citations, and cross-references are outside this inventory.

## Feature: textAlign: justify

### Engine: jsPDF

- Status: Available with issues; rich text can leave uneven right edges and has no syllable hyphenation.
- Implementation: [`Text.render`](../jspdf/Text.ts) passes `align: 'justify'` and the padded `maxWidth` to jsPDF. For rotated multiline text it places words along the rotated baseline itself. [`RichTextFlow`](../jspdf/Delta.ts), shared by `Paragraph` and `Delta`, expands eligible inter-word gaps and carries adjusted advances into decorations and link rectangles. [PDF regressions](../tests/regression/jspdf-regression.test.ts) check plain text, style boundaries, link hitboxes, narrow lines, and paragraph continuation; [integration tests](../tests/pdf-integration.test.ts) check rotated justification.
- Issues: Rich-text justification deliberately leaves a line ragged if any added gap would exceed that gap's original width; it excludes list items and headings. Final paragraph lines are not stretched. This is not Typst's paragraph optimization or hyphenation. Rotated and horizontal `Text` use different paths; the rotated regression is jsPDF-only.

### Engine: typst

- Status: Available with native hyphenation; rotated justification lacks a dedicated PDF assertion.
- Implementation: [`typstParagraphs` and `deltaSource`](../typst/delta-to-typst.ts) set native `par(justify: true)`; [`Text`](../typst/nodes.ts) uses the same paragraph setup, including inside native rotation. Typst owns line breaking and space adjustment. The German multipage report in [integration tests](../tests/pdf-integration.test.ts) exercises justified flow.
- Issues: Native line breaking and language-dependent hyphenation need not match jsPDF. The report test exercises justification but does not measure every line's right edge, and there is no equivalent Typst-specific rotated-justify assertion in the current suite.

## Feature: rich-text wrapping and long-word splitting

### Engine: jsPDF

- Status: Available with issues for narrow widths and complex scripts.
- Implementation: [`RichTextFlow`](../jspdf/Delta.ts) tokenizes styled segments into whitespace/word runs, measures font spans, wraps at whitespace, and binary-searches a fitting prefix for an overlong token. It caches measurements during preparation. Plain [`Text`](../jspdf/Text.ts) instead calls `splitTextToSize`. [Delta unit tests](../tests/delta-node.test.ts) cover whitespace wrapping; [PDF regressions](../tests/regression/jspdf-regression.test.ts) cover narrow columns, styled spans, and fallback graphemes.
- Issues: The custom rich-text path is greedy, with no dictionary hyphenation or full shaping engine. Font size is block-level; inline Delta `size` is intentionally ignored. A single glyph wider than the available width is forced onto a line to ensure progress. Grapheme-safe splitting is conditional on the fallback path, not a universal Unicode line-breaking guarantee.

### Engine: typst

- Status: Available with native shaping, wrapping, and hyphenation.
- Implementation: [`deltaSource`](../typst/delta-to-typst.ts) emits styled `text` inside paragraphs, native lists, or headings; [`nodes.ts`](../typst/nodes.ts) emits content rather than prewrapped coordinates. Typst owns shaping, wrapping, ligatures, and language-based hyphenation. [Integration tests](../tests/pdf-integration.test.ts) cover converted rich text, wrapped explicit links, and multipage German text.
- Issues: The shared block-size policy still applies. Native shaping and break choices differ from jsPDF. Synchronous node metrics do not expose the compiler's actual wrapped lines or fragments.

## Feature: font fallback and Unicode coverage

### Engine: jsPDF

- Status: Partial; rich text falls back within the supported encodings and scripts.
- Implementation: [`RichTextFlow`](../jspdf/Delta.ts) checks WinAnsi or TrueType glyph coverage, segments graphemes with `Intl.Segmenter`, selects primary/fallback spans, and substitutes one replacement per unsupported grapheme. [`Renderer.prepareDeltaFallback`](../jspdf/Renderer.ts) registers selected bundled faces through jsPDF. [PDF regressions](../tests/regression/jspdf-regression.test.ts) verify fallback styles, combining marks across style boundaries, links, wrapping, unsupported emoji/CJK, and no unnecessary bundled-font embedding for WinAnsi-only text. [Coverage tests](../tests/pdf-integration.test.ts) distinguish font presets.
- Issues: This is not general script shaping. Surrogates, supplementary characters, variation selectors, and default-ignorable sequences are rejected by the coverage check; output can be `�` or `?`. Plain `Text` does not use this rich-text fallback algorithm. A fallback override must be a registered Identity-H TrueType family with suitable glyphs.

### Engine: typst

- Status: Available for glyphs covered by loaded fonts.
- Implementation: [`deltaSource`](../typst/delta-to-typst.ts) emits font-family fallback tuples; [`compiler.ts`](../typst/compiler.ts) loads bundled/custom font bytes, and Typst selects and shapes glyphs. [`fonts/generate.py`](../fonts/generate.py) uses fontTools to subset upstream fonts and instantiate jsPDF's static faces; those are dependency operations, not a new font renderer. [Integration tests](../tests/pdf-integration.test.ts) check selected preset coverage, including handwritten Typst.
- Issues: Only loaded fonts are available; even the full Source Sans 3 preset does not supply every script or symbol. The node `Text` font tuple and rich-text tuple are not identical override surfaces. Missing glyphs do not acquire jsPDF's replacement policy automatically.

## Feature: font-box height and line-height compatibility

### Engine: jsPDF

- Status: Available; plain and rich-text nodes have different line-height contracts.
- Implementation: [`Text`](../jspdf/Text.ts) uses standard-fonts `FontBBox` or jsPDF TrueType ascender/descender metadata, sets the first alphabetic baseline from ascent, and floors line advance at ascent + descent. [`RichTextFlow`](../jspdf/Delta.ts) separately sums unkerned AFM WinAnsi advances to match emitted `Tj` text, falling back to jsPDF widths for other fonts. [PDF regressions](../tests/regression/jspdf-regression.test.ts) check `AVAVAV` advances and leading; [integration tests](../tests/pdf-integration.test.ts) check font-box floors in both orientations.
- Issues: `Text` and rich text are distinct contracts: rich-text line height is `fontSize * lineHeightMultiplier`, not the `Text` font-box floor. Unknown plain-text font metrics fall back to 800/-200 units. The renderer's generic `getTextHeight` is a simple estimate, not the same calculation as `Text.height`.

### Engine: typst

- Status: Available; compiler layout is authoritative and synchronous JS metrics are approximate.
- Implementation: [`typstParagraphs`](../typst/delta-to-typst.ts) measures a native font box and converts a desired baseline factor into `par.leading`, clamped at zero. Generated text uses ascender/descender edges. [Integration tests](../tests/pdf-integration.test.ts) verify the font-box floor and baseline spacing for `Text` and Typst `Delta`.
- Issues: [`Renderer.getTextWidth`](../typst/renderer.ts) is an estimated character-count width; `getTextHeight` and JS `Text.height` are estimates too. They are not authoritative compiler measurements, particularly for custom fonts, shaping, rotation, or wrapped text. Native body layout remains authoritative.

## Feature: textOrientation: bottom-to-top

### Engine: jsPDF

- Status: Available for rotated `Text`, not vertical script shaping.
- Implementation: [`Text`](../jspdf/Text.ts) swaps measurement axes, wraps against available height, maps physical padding/cross-axis alignment, emits `angle: 90`, and positions unequal multiline center/right lines individually. [Unit tests](../tests/text-orientation.test.ts) verify the adapter; [integration tests](../tests/pdf-integration.test.ts) check wrapped line geometry and the complete orientation example.
- Issues: This rotates horizontal text rather than implementing vertical writing or script-specific glyph orientation. Wrapping depends on the supplied/parent/page height; explicit fixed-height boxes differ from naturally sized labels. It is a `Text` setting, not a rich-paragraph orientation API.

### Engine: typst

- Status: Available for rotated `Text`, not vertical script shaping.
- Implementation: [`Text.textLayout`](../typst/nodes.ts) emits `rotate(-90deg, reflow: true)` with nested reading-axis and physical-axis `align` calls. Typst handles transformed layout and wrapping. The same [integration alignment matrix and wrapped-label tests](../tests/pdf-integration.test.ts) exercise both engines.
- Issues: Rotation is not native vertical writing. The adapter still maps the legacy box semantics, and estimated JS dimensions should not be treated as actual rotated compiler geometry.

## Feature: verticalAlign inside padded text boxes

### Engine: jsPDF

- Status: Available for `Text` in both orientations.
- Implementation: [`Text.render`](../jspdf/Text.ts) calculates remaining inner space and applies top/middle/bottom factors across the reading direction, separately from `textAlign`. [Integration tests](../tests/pdf-integration.test.ts) check nine alignments in both orientations, unequal padding, defaults, min-height growth, and multiline content.
- Issues: Defaults are top for horizontal text and middle for rotated text. Excess content is not clipped by an overflow API; negative free space is clamped to zero. The setting belongs to `Text`, not `Paragraph`.

### Engine: typst

- Status: Available for `Text` in both orientations.
- Implementation: [`Text` and `Node.toTypst`](../typst/nodes.ts) map middle to `horizon`, use native alignment, and use a grid/minimum-height track when required. The same [integration tests](../tests/pdf-integration.test.ts) inspect emitted positions.
- Issues: The legacy names describe physical cross-axis placement for rotated text, not CSS `vertical-align`. No general rich-paragraph alignment API is implied.

## Feature: Row wrap, columnGap, and justify

### Engine: jsPDF

- Status: Available for fixed-width children; no flex shrink.
- Implementation: [`Row`](../jspdf/Row.ts) asks [`layoutRow`](../yoga/layout.ts) for flex line indices and horizontal offsets, then creates per-line PDF rows and renders their children. [`bridge.cpp`](../yoga/bridge.cpp) configures native Yoga gap, flex-wrap, and justify-content. [Yoga tests](../tests/yoga-layout.test.ts) check fractional widths and zero-height line indices; [PDF integration tests](../tests/pdf-integration.test.ts) check gap-aware wrapping/distribution.
- Issues: Do not rate wrapping or space-between distribution as a handwritten jsPDF algorithm. Yoga receives measured widths only; row heights, padding, stretching, and page fragments remain local code. Explicit child widths never shrink, so a nonwrapping row can overflow.

### Engine: typst

- Status: Available with approximate grouping for fit-content text.
- Implementation: [`Row.wrap`](../typst/nodes.ts) groups children using accumulated widths plus `columnGap`. Each resulting row emits a native `grid`, using `1fr` spacer tracks for space-between and halved gutters around those spacers. [Integration tests](../tests/pdf-integration.test.ts) cover gap-aware wrapping and distribution.
- Issues: Typst's grid is not a flex-wrap engine. The grouping relies on JS `node.width`, including estimated fit-content text widths, while final content is typeset natively. This can differ from Yoga and is a custom compatibility algorithm despite the native grid output.

## Feature: sibling margins and empty-body-node handling

### Engine: jsPDF

- Status: Available for nonnegative vertical sibling margins and empty flow nodes.
- Implementation: [`Node.gapAfter`/`flowOffset`](../jspdf/Node.ts), [`Column`](../jspdf/Column.ts), [`SplittableColumn`](../jspdf/SplittableColumn.ts), and [`Renderer`](../jspdf/Renderer.ts) use the larger adjacent nonnegative margin for fitting and drawing, omit outer gaps, and skip zero-height body boxes with one warning per render while preserving requested breaks. [Integration tests](../tests/pdf-integration.test.ts) cover page edges, nested columns, collapsed fitting, empty boxes, and negative-margin rejection.
- Issues: This is deliberately not full CSS margin collapsing: no negative margins, parent-child propagation, empty-block chains, horizontal collapse, or flex-item collapse. Decorations and padding are outside the policy.

### Engine: typst

- Status: Available for nonnegative vertical sibling margins and empty flow nodes.
- Implementation: [`flowGap`, columns, and rich-text outer margins](../typst/nodes.ts) compute one collapsed gap and emit weak vertical space. [`Renderer`](../typst/renderer.ts) queries native measurements for custom nodes whose body emptiness is unknown, then omits zero-height nodes. [Integration tests](../tests/pdf-integration.test.ts) cover the shared cases plus native custom-box emptiness.
- Issues: Native weak gaps alone do not implement the API's full sibling/empty-node policy. Explicit nested breaks need custom fragment generation. Raw Typst is not subject to this node policy.

## Feature: pagination and splittable nodes

### Engine: jsPDF

- Status: Available with oversized-content and fragmentation limitations.
- Implementation: [`Renderer.#splitPages`](../jspdf/Renderer.ts) builds pages from measured flow boxes. [`SplittableText`](../jspdf/SplittableText.ts) divides native-wrapped lines; [`SplittableColumn`](../jspdf/SplittableColumn.ts) groups children; [`SplittableRow`](../jspdf/SplittableRow.ts) fragments children and inserts empty column placeholders; [`RichTextFlow.split`](../jspdf/Delta.ts) partitions prepared line/image units. [Regressions](../tests/regression/jspdf-regression.test.ts) cover short, oversized, and multipage Delta content without hanging; fixture snapshots cover nested splittable layout.
- Issues: Neither jsPDF nor Yoga performs this document pagination. Oversized indivisible content can overflow; splittable-row code logs and places unsplittable overflowing children. This is not a general widow/orphan or CSS fragmentation implementation, and not every nested flag combination has an explicit assertion.

### Engine: typst

- Status: Available; actual fragments are not accessible through the JS node API.
- Implementation: [`Node.toTypst`](../typst/nodes.ts) maps splittability to native block/grid breakability. Typst performs natural page breaking. `Column.fragments` and [`Renderer`](../typst/renderer.ts) separately lower nested `breakPageAfter` into page breaks. [Integration tests](../tests/pdf-integration.test.ts) cover multipage flow and explicit breaks without a trailing blank page.
- Issues: `split()` does not return native fragments and `Text.lines` is not a list of compiler-wrapped lines. Fixed-height nodes are unbreakable. A class named `Splittable*` does not make arbitrary oversized native content safely breakable.

## Feature: PageBreak and intentional blank pages

### Engine: jsPDF

- Status: Available in document flow and variable-height `SplittableColumn` chains.
- Implementation: [`PageBreak`](../jspdf/PageBreak.ts), [`Renderer`](../jspdf/Renderer.ts), and [`SplittableColumn`](../jspdf/SplittableColumn.ts) pass explicit boundary markers through column splitting. The paginator defers weak boundaries until real content arrives and materializes strong boundaries immediately, including intentional blank pages. [PDF tests](../tests/page-break.test.ts) check page content and counts, including around explicit pages and decorations.
- Issues: A break cannot appear inside a row or fixed/indivisible box, a fixed `addPage` body, or a header or footer. It does not turn an oversized box into breakable content.

### Engine: typst

- Status: Available in the same flow contexts.
- Implementation: [`PageBreak`](../typst/nodes.ts) emits native `pagebreak(weak: ...)`. The node adapter lifts column boundary markers to the document level. [`Renderer`](../typst/renderer.ts) suppresses leading weak boundaries and redundant weak-only sections around its native `page` wrappers. [PDF tests](../tests/page-break.test.ts) verify page counts, placement, and structural restrictions.
- Issues: The shared node API deliberately excludes contexts where native page breaks cannot cooperate with its containing box or explicit page contract. Use handwritten Typst when a document needs custom page definitions.

## Feature: dontBreakAfter and heading keep-with-next

### Engine: jsPDF

- Status: Available when the kept content fits on a fresh page.
- Implementation: [`Renderer`](../jspdf/Renderer.ts) and [`SplittableColumn`](../jspdf/SplittableColumn.ts) move a fitting chain of preceding `dontBreakAfter` boxes onto the next page. [`RichTextFlow.split`](../jspdf/Delta.ts) groups heading lines, intervening blanks, and following content. [PDF regressions](../tests/regression/jspdf-regression.test.ts) exercise wrapped Delta headings with nested/non-nested flow; [integration tests](../tests/pdf-integration.test.ts) compare plain headings with the flag enabled/disabled.
- Issues: Keeping content together is conditional on the group fitting a fresh page. It is not an unconditional no-break guarantee or a full paragraph orphan-control mechanism.

### Engine: typst

- Status: Available; grouping follows native sticky-block rules.
- Implementation: [`Node.toTypst`](../typst/nodes.ts) emits native block `sticky`; rich-text headings use native `heading`. Shared [integration tests](../tests/pdf-integration.test.ts) verify plain-heading keep-with-next and the disabling override.
- Issues: Plain heading output explicitly disables the native heading's sticky default so the outer node flag controls it. Delta headings retain native heading semantics, which need not reproduce every jsPDF grouping decision.

## Feature: Heading, H1–H6, and Quill heading styles

### Engine: jsPDF

- Status: Available for visual styling; no semantic heading tags.
- Implementation: [`shared/headings.ts`](../shared/headings.ts) resolves level scales, margins, local/renderer overrides, and default keep-with-next. [`shared/delta.ts`](../shared/delta.ts) shifts/caps Quill levels with `headingLevelMax`. [`Text`](../jspdf/Text.ts) and [`RichTextFlow`](../jspdf/Delta.ts) consume these values. [Integration tests](../tests/pdf-integration.test.ts) check resulting font sizes, weights, margins, override precedence, and H6 capping.
- Issues: Headings are visual text only: jsPDF output has no heading structure tags here. Style defaults are repository policy, not jsPDF defaults. Plain heading sizes use a base size of 12, while Delta styles scale from its body size.

### Engine: typst

- Status: Available with semantic heading tags.
- Implementation: [`Text`](../typst/nodes.ts) and [`deltaSource`](../typst/delta-to-typst.ts) emit native `heading(level: ...)` with the shared styles and controlled spacing. [Integration tests](../tests/pdf-integration.test.ts) verify overrides and actual `H1`/`H2`/`P` structure roles.
- Issues: The wrapper overrides native heading styling/spacing; it does not implement heading tagging itself. Tags do not establish complete document accessibility, bookmark parity, or PDF/UA compliance.

## Feature: ordered/unordered lists, nesting, marker gutters, and per-kind styles

### Engine: jsPDF

- Status: Available, including right-aligned numbers and independent ordered/unordered spacing; no semantic tags.
- Implementation: [`RichTextFlow`](../jspdf/Delta.ts) manually maintains per-depth/type counters, measures the widest sibling marker before wrapping, draws numbered markers/circular bullets, aligns continuation lines to the item column, and inserts item spacing. [`shared/rich-text.ts`](../shared/rich-text.ts) lowers typed lists to the same blocks. [Unit tests](../tests/delta-node.test.ts) cover numbering across nested lists and reset at paragraphs; [integration tests](../tests/pdf-integration.test.ts) check double-digit markers, hanging indents, link rectangles, and independent inset/gap overrides.
- Issues: Counter/gutter state is local to one rich-text flow, not a document-wide numbering service. This is drawn content, not native tagged list semantics. Numbering styles beyond decimal and the implemented bullet are not exposed.

### Engine: typst

- Status: Available, including right-aligned numbers and independent ordered/unordered spacing.
- Implementation: [`deltaSource`](../typst/delta-to-typst.ts) translates flat Delta indentation to nested native `enum`/`list` markup and maps `orderedList` and `unorderedList` independently. Typst owns counters, right-aligned number markers, marker-track width, and continuation alignment. The extra item gap is relative to native paragraph leading. [Integration tests](../tests/pdf-integration.test.ts) check nesting without lost numbering, double-digit/wrapped alignment, and independent inset/gap overrides.
- Issues: Flat Quill indent jumps are clamped to one additional nesting level at a time. Native gutters and spacing are not pixel-identical to the manual jsPDF version. Do not describe native counter calculation as a custom algorithm.

## Feature: underline, descender gaps, and strikethrough

### Engine: jsPDF

- Status: Available with approximate descender avoidance and strikethrough metrics.
- Implementation: [`RichTextFlow.#renderLineUnit`](../jspdf/Delta.ts) derives underline position/thickness from standard-fonts AFM or TrueType metadata, uses fallback ratios when absent, and draws line segments around the advances of Latin `g j p q y` graphemes. Strike uses a fixed em-relative position/thickness. [PDF regressions](../tests/regression/jspdf-regression.test.ts) check metric fallbacks, font-size scaling, custom thickness, and adjacent descender gaps; [integration tests](../tests/pdf-integration.test.ts) verify thicker strokes grow away from the text.
- Issues: Descender avoidance is a Latin character heuristic over whole advances, not outline intersection. Mixed-font runs use one underline position/thickness; strike is heuristic too. The tests do not establish collision-free decoration for arbitrary scripts/fonts.

### Engine: typst

- Status: Available with native decoration and tuned bundled-font underline placement.
- Implementation: [`deltaSource`](../typst/delta-to-typst.ts) emits native `underline` and `strike`. For Source Sans 3 it calculates stroke/offset so increased thickness grows downward; custom-font underline offset remains native. [Integration tests](../tests/pdf-integration.test.ts) check downward growth and compare custom-font output directly with handwritten native Typst.
- Issues: Only the bundled-family path uses the explicit compatibility offset. Native decoration/descender handling should not be rated as the jsPDF Latin heuristic, and changing custom-font thickness does not promise the bundled-font placement policy.

## Feature: automatic and explicit links across wrapped styled content

### Engine: jsPDF

- Status: Available; automatic links default to clickable without adding styling.
- Implementation: Shared [`autoLinkSegments`](../shared/delta.ts) recognizes bare HTTP(S) URLs per run and preserves explicit targets. [`parseLink`](../shared/util.ts) trims targets and checks `URL.canParse` without a base. [`RichTextFlow`](../jspdf/Delta.ts) calculates each linked run's hitbox and emits native `doc.link`; [`Node`](../jspdf/Node.ts) links a whole box. [Integration tests](../tests/pdf-integration.test.ts) verify complete destinations across wrapped URLs, the three automatic-link behaviors, and explicit-target validation.
- Issues: Detection is limited to supported rich-text runs and does not join runs across formatting boundaries. Explicit-target validation is syntax-only, not a scheme allowlist. Viewer-generated automatic links are outside library control.

### Engine: typst

- Status: Available with the same three automatic-link behaviors on rich-text nodes and `deltaToTypst`.
- Implementation: The same shared detection and validation run in [`deltaSource`](../typst/delta-to-typst.ts); `withLink` wraps output in native `link` and Typst calculates its annotation geometry. Literal `text(...)` output keeps unannotated node text out of native markup autolinking. [Integration tests](../tests/pdf-integration.test.ts) check auto-link modes, full explicit targets, invalid targets, and native autolinking in handwritten Typst.
- Issues: The same per-run and explicit-target limits apply. Handwritten `.typ` retains native rules. PDF annotation tests do not establish every viewer's click behavior.

## Feature: Table rows, pagination, and repeating headers

### Engine: jsPDF

- Status: Available for intact rows and repeated headers; no table tags.
- Implementation: [`Table`](../jspdf/Table.ts) measures rich-text cells, takes the tallest cell plus padding as row height, partitions at row boundaries, copies leading header rows into each fragment, draws grid lines, and paints cells. [`tableLayout`](../shared/table.ts) validates rectangular input and explicit/even widths. [Table tests](../tests/table.test.ts) check repeated contiguous headers, intact wrapped rows, no orphan header, even/fixed widths, links, and oversized-row rejection.
- Issues: No AutoTable plugin or Yoga table algorithm is used. Header/body rows must fit a fresh body together; otherwise pagination throws. No row splitting, cell spans, automatic content-based column sizing, or table accessibility tags are implemented.

### Engine: typst

- Status: Available with native table tags and semantic column headers; oversized rows can clip.
- Implementation: [`Table`](../typst/table.ts) emits native `table`, `table.header(repeat: true)`, and unbreakable cells. Typst owns row sizing, page breaks, header repetition, and table tags. [Table tests](../tests/table.test.ts) check continuation content plus actual `Table`/`TR`/`TH`/`TD` structure roles.
- Issues: An oversized unbreakable row may overflow or clip instead of being rejected. The [table review](./table_review.md) records why first-column row headers are not supported by the bundled compiler, plus limits on row splitting, spans, and automatic column widths.

## Feature: Image auto dimensions and maximum bounds

### Engine: jsPDF

- Status: Available for images with readable intrinsic dimensions.
- Implementation: [`Image.prepareForRender`](../jspdf/Image.ts) resolves `'auto'` from intrinsic aspect ratio and scales dimensions with a no-upscale minimum of width/height limits. [`RichTextFlow`](../jspdf/Delta.ts) separately implements embed sizing, including clamping to the available inner width. [Image unit tests](../tests/image-auto-size.test.ts) cover both automatic axes, intrinsic size, max bounds, and no upscaling; [PDF fixture snapshots](../tests/regression/jspdf-regression.test.ts) cover auto/max-fit images.
- Issues: Plain nodes and Delta use separate sizing paths. Supplying two numeric dimensions can intentionally distort the image. This policy should not be attributed to Yoga or jsPDF's image encoder. Intrinsic pixel dimensions become design-unit dimensions; there is no DPI-aware physical-size policy here.

### Engine: typst

- Status: Available for supported sources; less direct edge-case coverage than jsPDF.
- Implementation: [`Image.prepareForRender`](../typst/nodes.ts) calculates dimensions/max-bound scaling in JS before emitting native `image(..., fit: "stretch")`. Typst `Delta` constructs these image nodes with available-width limits. [Integration tests](../tests/pdf-integration.test.ts) exercise images in the node-built report and converted Delta; direct utility conversion instead emits native `fit: "contain"` with optional point dimensions.
- Issues: Do not mistake the presence of native `image` for native implementation of this adapter's sizing policy. The dedicated auto-size unit suite currently imports only jsPDF; Typst's edge-case matrix is less directly covered. Utility conversion does not use the node sizing algorithm. `altText`/Quill `alt` are native Typst PDF metadata, verified separately by integration tests, not visible captions.

## Feature: image acquisition, intrinsic-size decoding, and JPEG orientation

### Engine: jsPDF

- Status: Available with a browser-only JPEG orientation workaround.
- Implementation: [`Renderer`](../jspdf/Renderer.ts) caches image loads, reads PNG/JPEG dimensions from bytes in Node, and uses browser `Image` for intrinsic size. In browsers it decodes JPEG EXIF orientation through `createImageBitmap` and redraws/re-encodes JPEG on a canvas before `addImage`, explicitly working around jsPDF behavior. [Image fixtures](../playground/cases/image-comparison.ts) provide manual comparison material; [regression fixtures](../tests/regression/jspdf-regression.test.ts) exercise ordinary image output.
- Issues: The Node path accepts PNG/JPEG only and does not run the browser EXIF-normalization workaround. Canvas conversion recompresses JPEGs. Current automated tests do not specifically assert browser EXIF orientation; the comparison fixture alone is not a passing automated test.

### Engine: typst

- Status: Available for supported sources; JPEG orientation parity is unverified.
- Implementation: [`Renderer.#asset` and `getImageDimensions`](../typst/renderer.ts) cache local/fetched bytes, parse PNG/JPEG dimensions in JS, and fall back to `createImageBitmap` where available. Bytes become compiler virtual files; native Typst embeds the image. [Integration tests](../tests/pdf-integration.test.ts) exercise file-backed node images and utility images supplied through virtual files.
- Issues: Nonbrowser auto measurement expects PNG/JPEG; it is narrower than all image formats native Typst can render. There is no equivalent explicit EXIF canvas-normalization path, and current tests do not establish cross-engine EXIF parity. Utility `imagePath` maps names but does not fetch images.

## Feature: vector Svg nodes and intrinsic dimensions

### Engine: jsPDF

- Status: Available in browsers with `svg2pdf.js`; unavailable in plain Node.
- Implementation: [`svgDimensions`](../shared/svg.ts) reads SVG lengths and the `viewBox`; [`Svg`](../jspdf/Svg.ts) reuses image sizing and the renderer's cached source loader. The optional `svg2pdf.js` peer renders the vectors using browser SVG measurement. The browser check found no raster image operators for the tested vector asset.
- Issues: Browser DOM and peer dependency are required; supported SVG features depend on `svg2pdf.js`. jsPDF does not write tagged SVG alternative text.

### Engine: typst

- Status: Available in Node and browsers with optional figure alternative text.
- Implementation: [`Svg`](../typst/nodes.ts) reuses the shared intrinsic-size parser and image-sizing policy, then emits native `image` with `fit: "contain"` and an optional `alt`. [SVG tests](../tests/svg.test.ts) inspect output text, vector operators, and tags.
- Issues: Internal SVG links are not retained; a whole-node link is available. Use trusted, self-contained SVG artwork. SVG layout, fonts, and supported constructs can differ from jsPDF.

## Feature: headers, footers, page numbers, and explicit page orientation

### Engine: jsPDF

- Status: Available; variable-height footer factories need a sufficient reserved height.
- Implementation: [`Renderer`](../jspdf/Renderer.ts) measures/reserves decorations, paginates, calls the footer factory with known page/total counts, draws repeated decorations, switches native A4 orientation, and validates content on explicitly unsplittable pages. [Integration tests](../tests/pdf-integration.test.ts) cover aligned insets, external decoration gaps, mixed portrait/landscape pages, and oversized explicit-page rejection; [basic-layout snapshots](../tests/regression/jspdf-regression.test.ts) cover repeating numbered decorations.
- Issues: Footer preparation starts from a page-1/total-1 sample. A later factory result that grows beyond the reserved height does not trigger global body repagination; reserve an explicit sufficient height. Fixed explicit node widths are not automatically resized for page orientation.

### Engine: typst

- Status: Available; variable-height footer factories need a sufficient reserved height.
- Implementation: [`Renderer`](../typst/renderer.ts) builds orientation sections and native page templates, queries native decoration heights when unspecified, compiles metadata to discover page count/orientations for footer factories, then compiles final per-page footer content. Explicit pages use native measurement plus a fit check. [Integration tests](../tests/pdf-integration.test.ts) cover mixed orientation, measured landscape decorations, numbered footers, and explicit-page rejection.
- Issues: Native Typst could number pages directly; the extra pass exists to support arbitrary JS footer factories. Height reservation uses a representative footer; callers must reserve enough height for varying content. This is not an iterative pagination/decoration convergence algorithm. Absolute `render(x, y)` hooks are supported in decorations only, not as a body-node painting API.

## Feature: fillHeight, fullHeight, fillLastPage, floatBottom, and end-of-document content

### Engine: jsPDF

- Status: Available in specific container contexts; flag combinations are not fully verified.
- Implementation: [`Row`](../jspdf/Row.ts) sets child fixed heights for `fillHeight`; [`Node`](../jspdf/Node.ts) derives `fullHeight` from parent rendered height and extends a final box into remaining page space for `fillLastPage`. [`Column`](../jspdf/Column.ts) positions a final `floatBottom` child, and [`Renderer`](../jspdf/Renderer.ts) separately reserves/places end-of-document content and its optional background. [Snapshot fixtures](../tests/regression/jspdf-regression.test.ts) exercise ordinary stretched rows; the other flags are source-evidenced, without dedicated current assertions.
- Issues: These flags are not a general flex-grow/absolute-position system. They have container/final-child/final-node conditions and use actual PDF-unit heights internally. There is no dedicated cross-engine flag-combination matrix; ordinary row snapshots do not establish all these flags' correctness.

### Engine: typst

- Status: Available in specific container contexts; parity across flag combinations is unverified.
- Implementation: [`Row` and `Node.toTypst`](../typst/nodes.ts) use stretched grid cells and a final `1fr` block; a final `floatBottom` child in a fixed-height column gets a `v(1fr)` spacer. [`Renderer`](../typst/renderer.ts) emits fractional remaining space for end-of-document content/background.
- Issues: These are contextual mappings, not a direct reimplementation of jsPDF coordinates. In particular, `floatBottom` is emitted only for the final child of a fixed-height column. Current integration tests do not comprehensively assert parity across these flags, so source support should not be rated as fully verified parity.

## Feature: Quill Delta and typed-content normalization

### Engine: jsPDF

- Status: Available for insert-only Delta and typed rich text.
- Implementation: [`shared/delta.ts`](../shared/delta.ts) interprets insert-only operations, line-ending block attributes, images, colors, dimensions, and shifted heading levels. [`shared/rich-text.ts`](../shared/rich-text.ts) converts `Paragraph`/`ListItem` inputs into the same parsed blocks consumed by [`RichTextFlow`](../jspdf/Delta.ts). [Unit tests](../tests/delta-node.test.ts) cover styled text, lists, image/newline boundaries, and pagination; [PDF regressions](../tests/regression/jspdf-regression.test.ts) cover colors and fallback behavior.
- Issues: Delta is not a full Quill editor or OT interpreter: retain/delete operations and non-image embeds are not rendered. Typed paragraph newlines normalize to spaces. Inline font size is intentionally ignored; block newline attributes determine size. The typed nodes and Delta share a block model rather than Delta constructing a public node for every paragraph/list.

### Engine: typst

- Status: Available for insert-only Delta and typed rich text.
- Implementation: The same [shared normalization](../shared/delta.ts) feeds [`deltaSource`](../typst/delta-to-typst.ts), reused by node `Delta` and `deltaToTypst`. It escapes literal strings, emits styles/links/native lists/headings, translates blank-line/heading spacing, and resolves image names through a callback. [Integration tests](../tests/pdf-integration.test.ts) compile literal text, styled content, lists, links, caller-provided images, heading shifts, and image alternative text.
- Issues: Source generation and custom spacing/nesting policies are repository code, but shaping/list counters/page layout remain native. Unsupported input has the same insert-only limitations. The standalone converter uses points and caller-supplied asset paths; the node API converts design units and loads assets. Raw handwritten Typst is trusted source and bypasses this literal-text adapter.
