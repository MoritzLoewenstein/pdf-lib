# Changelog

## 1.1.0

### Breaking changes

- Both renderers now use PDF points for layout measurements and drawing coordinates, including custom jsPDF drawing. Remove calls to `toPDFUnit()`, `fromPDFUnit()` and `toPt()`. Numeric inputs still mean points. Replace Typst's `renderer.points()` with the `points` export, available from all three entry points. Use `points('10mm')` for calculations or pass `'10mm'` directly as a length.
- TypeScript now rejects unknown keys in node settings literals.
- Use `fontWeight: 'bold'` and `fontStyle: 'italic'` independently on `Text`, headings and rich text runs. Both also accept `'normal'`. Replace `fontWeight: 'bolditalic'` with both settings and rename `HeadingStyle.weight` to `fontWeight`.
- In rich text runs, replace `bold` and `italic` with the font settings above. Replace `underline` and `strikethrough` with `textDecorationLine: 'underline'`, `'line-through'`, `'underline line-through'` or `'none'`. Quill Delta keeps its original attributes.
- Replace `linkColor` and `underlineLinks` with `linkStyle: { color, textDecorationLine }`. Rename `underlineThickness` to `textDecorationThickness`; it applies to both underlines and strike-throughs.
- Replace `verticalAlign: 'top' | 'middle' | 'bottom'` with `alignContent: 'start' | 'center' | 'end'`, respectively. Replace `textOrientation: 'horizontal' | 'bottom-to-top'` with `writingMode: 'horizontal-tb' | 'sideways-lr'`.
- Use `'none'` instead of `'unset'` to remove a border or a single side.
- Replace `fillHeight: false` on a `Row` with `alignItems: 'flex-start'`. The default is `'stretch'`. Replace `fullHeight: true` on a child with `alignSelf: 'stretch'`. Use `'flex-start'` to opt out or `'auto'` to inherit the row setting.
- Replace `floatBottom: true` with `marginTop: 'auto'` on the last child of a fixed-height `Column`. Multiple auto margins share the free space equally.
- Rename `headingLevelMax` to `headingStartLevel` in `Delta` and `deltaToTypst()`. This is the output level for Quill H1.
- Replace `save(name, true)` with `save(name, { debug: true })` to preview a PDF in the browser.
- Replace `registerFont(name, style, weights)` with `await renderer.addFont(name, source, { fontWeight, fontStyle })` for each face. Pass a URL string or `Uint8Array` and omit the options for regular text. The renderer no longer assumes a `/pdf/` directory.

### Spacing

- Set all four page margins with `new Renderer({ margin: '15mm' })`. Individual sides override `margin`.
- Use `gap` on `Column`, `Row`, `Grid` and `Table`. `rowGap` and `columnGap` override their respective axes. Column gaps add to collapsed margins, and wrapped rows use `rowGap` between lines. Gaps do not carry across page breaks.

### Runtime and images

- Node.js 26 and newer are supported without an exact patch version requirement.
- In Node.js, both renderers load PNG and JPEG images from paths and `file:`, HTTP(S), `data:` and `blob:` URLs.
