import { createHighlighterCore } from 'shiki/core';
import { createJavaScriptRegexEngine } from 'shiki/engine/javascript';
import typescript from 'shiki/langs/typescript.mjs';

const theme = {
	name: 'paper',
	type: 'light',
	settings: [
		{ settings: { foreground: '#1b2560', background: '#f6f5f0' } },
		{ scope: ['keyword', 'storage'], settings: { fontStyle: 'bold' } },
		{ scope: ['string'], settings: { fontStyle: 'italic' } },
		{
			scope: ['entity.name.function', 'support.function'],
			settings: { fontStyle: 'underline' },
		},
	],
};
const shiki = await createHighlighterCore({
	langs: [typescript],
	themes: [theme],
	engine: createJavaScriptRegexEngine(),
});
const code = document.getElementById('example-code');
const { tokens } = shiki.codeToTokens(code.textContent, {
	lang: 'typescript',
	theme: theme.name,
});
const fragment = document.createDocumentFragment();
for (const [index, line] of tokens.entries()) {
	if (index) fragment.append('\n');
	for (const token of line) {
		if (!token.fontStyle) {
			fragment.append(token.content);
			continue;
		}
		const span = document.createElement('span');
		span.className = `ts-${token.fontStyle}`;
		span.textContent = token.content;
		fragment.append(span);
	}
}
code.replaceChildren(fragment);
