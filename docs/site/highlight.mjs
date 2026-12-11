import { readdir, readFile, writeFile } from 'node:fs/promises';
import { parse, parseFragment, serialize } from 'parse5';
import { createHighlighter } from 'shiki/bundle/web';
import { createJavaScriptRegexEngine } from 'shiki/engine/javascript';

// Parcel 3's QuickJS plugin runtime cannot compile all of Shiki's regexes.
// Highlight the emitted HTML under Node instead, keeping Shiki out of the site.
const theme = 'github-dark';
const shiki = await createHighlighter({
	langs: ['bash', 'javascript', 'typescript'],
	themes: [theme],
	engine: createJavaScriptRegexEngine(),
});
const langs = new Set(shiki.getLoadedLanguages());

function* codeBlocks(node) {
	if (node.tagName === 'pre') {
		for (const child of node.childNodes) {
			if (child.tagName === 'code') yield child;
		}
		return;
	}
	for (const child of node.childNodes ?? []) yield* codeBlocks(child);
}

const dist = new URL('./dist/', import.meta.url);
for (const file of await readdir(dist)) {
	if (!file.endsWith('.html')) continue;
	const url = new URL(file, dist);
	const source = await readFile(url, 'utf8');
	if (!source.includes('language-')) continue;

	const document = parse(source);
	let changed = false;
	for (const code of codeBlocks(document)) {
		const lang = code.attrs
			.find(({ name }) => name === 'class')
			?.value.match(/(?:^|\s)language-(\S+)/)?.[1];
		const [text] = code.childNodes;
		if (
			!langs.has(lang) ||
			text?.nodeName !== '#text' ||
			code.childNodes.length !== 1
		)
			continue;

		// Keep the site's code panel and only replace its token markup.
		const html = shiki.codeToHtml(text.value, { lang, theme });
		const [pre] = parseFragment(html).childNodes;
		code.childNodes = pre.childNodes[0].childNodes;
		for (const child of code.childNodes) child.parentNode = code;
		changed = true;
	}
	if (changed) await writeFile(url, serialize(document));
}
