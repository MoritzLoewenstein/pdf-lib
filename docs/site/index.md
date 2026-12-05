# Build PDFs with document nodes

pdf-lib lets you build reports, invoices, and other paginated PDFs in JavaScript or TypeScript. Compose a tree of nodes for headings, text, images, lists, and tables instead of placing everything at fixed coordinates.

The layout borrows familiar ideas from the web: rows, columns, padding, borders, and grid tracks. It is not HTML or CSS rendering. Boxes are laid out on fixed A4 pages, content flows around headers and footers, and only some boxes can split across pages.

## Choose an engine

- **Typst** uses a bundled WebAssembly compiler for native text shaping, hyphenation, page flow, and PDF structure such as tagged headings and tables. Its `/typst` entry point does not load jsPDF.
- **jsPDF** uses Yoga for row layout and draws directly into jsPDF. Use `/jspdf` (also the root import) when you need the existing jsPDF document or custom drawing API.

Both expose the same document-building API, but line wrapping and page breaks can differ. See the [engine comparison](./engines.md) before switching an existing document.

Start with [installation and an example in the Reference](./reference.md), or edit and render an example in the [Playground](./playground.html).

Want a bigger example? [Orbit After Dark](https://github.com/MoritzLoewenstein/pdf-lib/blob/main/playground/cases/test-everything.ts) is a three-page zine built from the same nodes. If you already have Typst source or Quill Delta, see the [separate Typst utilities](./reference.md#raw-typst-and-deltatotypst).
