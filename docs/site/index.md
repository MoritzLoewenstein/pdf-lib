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
import { Renderer, Text } from '@moritzloewenstein/pdf-lib/typst';

const doc = new Renderer();
doc.addNode(new Text(doc, 'Hello, world!'));

const { diagnostics } = await doc.save('hello');
if (diagnostics.errors.length) {
	throw new Error(diagnostics.errors[0].message);
}
```
