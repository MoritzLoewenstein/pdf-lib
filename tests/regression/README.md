# PDF Regression Tests

Run `pnpm run test:pdf` to render every playground example with jsPDF and run the focused layout tests. The gallery checks page counts, dimensions, body landmarks, page counters and text origins. When adding an example, choose one distinctive body phrase per page in `landmarks`.

## Adding a regression test

Prefer a small document and a direct assertion about the failure, such as the last visible line or the edge of a link. Put cross-engine checks in the relevant [integration suite](../integration/). Use `testEngines` to run the same check against both renderers.

Use a snapshot only when the relative positions of several elements matter together. Add a minimal fixture under `Layout geometry` in `jspdf-regression.test.ts`. Each line records one PDF.js text fragment as `x y width height "text"`, in points rounded to one decimal. The origin is the lower-left corner of the page. Spaces and empty fragments are preserved.

Run `pnpm run test:pdf:update` only for intentional geometry changes, then review the changed coordinates and page breaks before committing.
