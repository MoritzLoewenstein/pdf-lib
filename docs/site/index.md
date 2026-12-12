# Build PDFs with web-style layout

pdf-lib is a JavaScript and TypeScript library for creating PDFs. Build documents from a tree of nodes, like HTML, and arrange them with CSS-inspired rows, columns, gaps, and padding. No HTML or CSS required.

<div class="install-tabs">

```sh
npm install @moritzloewenstein/pdf-lib
```

```sh
pnpm add @moritzloewenstein/pdf-lib
```

```sh
yarn add @moritzloewenstein/pdf-lib
```

```sh
bun add @moritzloewenstein/pdf-lib
```

</div>

With [Node.js set up](./usage-guide.md#install-and-build-a-document), save this as `hello.mjs` and run `node hello.mjs` to create `hello.pdf`:

```js
import { writeFile } from 'node:fs/promises';
import { Text } from '@moritzloewenstein/pdf-lib';
import { Renderer } from '@moritzloewenstein/pdf-lib/typst';

const doc = new Renderer();
doc.addNode(new Text('Hello, world!'));

const { pdf, diagnostics } = await doc.toUint8Array();
if (!pdf) throw new Error(diagnostics.errors[0].message);
await writeFile('hello.pdf', pdf);
```
