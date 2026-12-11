# Changelog

## 1.1.0

### Breaking changes

- Both renderers now use PDF points for layout measurements and drawing coordinates, including custom jsPDF drawing. Remove calls to `toPDFUnit()`, `fromPDFUnit()` and `toPt()`. Numeric inputs still mean points. Replace Typst's `renderer.points()` with the `points` export, available from all three entry points. Use `points('10mm')` for calculations or pass `'10mm'` directly as a length.
- TypeScript now rejects unknown keys in node settings literals. `Text` accepts `normal`, `bold`, `italic` or `bolditalic` for `fontWeight`.
- Replace `fillHeight: false` on a `Row` with `alignItems: 'flex-start'`. The default is `'stretch'`. Replace `fullHeight: true` on a child with `alignSelf: 'stretch'`. Use `'flex-start'` to opt out or `'auto'` to inherit the row setting.
- Replace `floatBottom: true` with `marginTop: 'auto'` on the last child of a fixed-height `Column`. Multiple auto margins share the free space equally.
- Rename `headingLevelMax` to `headingStartLevel` in `Delta` and `deltaToTypst()`. This is the output level for Quill H1.
- Replace `save(name, true)` with `save(name, { debug: true })` to preview a PDF in the browser.
- Replace `registerFont(name, style, weights)` with `await renderer.addFont(name, style, source)` for each face. Pass a URL string or `Uint8Array` instead of a list of weights. The renderer no longer assumes a `/pdf/` directory.

### Runtime and images

- Node.js 26 and newer are supported without an exact patch version requirement.
- In Node.js, both renderers load PNG and JPEG images from paths and `file:`, HTTP(S), `data:` and `blob:` URLs.
