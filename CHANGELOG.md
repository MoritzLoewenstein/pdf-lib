# Changelog

## 1.1.0

### Breaking changes

- Both renderers now use PDF points for layout measurements and drawing coordinates, including custom jsPDF drawing. Remove calls to `toPDFUnit()`, `fromPDFUnit()` and `toPt()`. Numeric inputs still mean points. Replace Typst's `renderer.points()` with the `points` export, available from all three entry points. Use `points('10mm')` for calculations or pass `'10mm'` directly as a length.
- TypeScript now rejects unknown keys in node settings literals. `Text` accepts `normal`, `bold`, `italic` or `bolditalic` for `fontWeight`.
- Rename `Row.fillHeight` to `stretchChildren`, `fullHeight` to `stretchSelf` and `floatBottom` to `pinToBottom` in node settings.
- Rename `headingLevelMax` to `headingStartLevel` in `Delta` and `deltaToTypst()`. This is the output level for Quill H1.
- Replace `save(name, true)` with `save(name, { debug: true })` to preview a PDF in the browser.
- Register each font face with `await renderer.registerFont(name, style, source)`. Pass a URL string or `Uint8Array` instead of a list of weights. The renderer no longer assumes a `/pdf/` directory.

### Runtime and images

- Node.js 26 and newer are supported without an exact patch version requirement.
- In Node.js, both renderers load PNG and JPEG images from paths and `file:`, HTTP(S), `data:` and `blob:` URLs.
