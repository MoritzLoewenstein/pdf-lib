import { expect, it } from 'vitest';
import { apiReference } from '../docs/site/api-reference.mjs';

it('moves web settings to Web Support without hiding required inputs or measurement results', () => {
	const reference = apiReference();
	expect(reference).not.toContain('paddingLeft?:');
	const [constructors] = reference.split('## Shared value types');
	expect(constructors).not.toContain('href?:');
	expect(constructors).not.toContain('id?:');
	expect(reference).toContain('TextSettings & { href: string }');
	expect(reference).toContain('gridTemplateColumns:');
	expect(reference).toContain('interface Measurement {\n  width: number;');
	expect(reference).toContain('./web-support.md#Row');

	const support = apiReference('web-support');
	expect(support).toMatch(/id="href" data-nodes="[^"]*\bRichTextRun\b/);
	expect(support).toMatch(/id="id" data-nodes="[^"]*\bText\b/);
	expect(support).toContain('id="colspan" data-nodes="Cell"');
	expect(support).toMatch(/id="lang" data-nodes="[^"]*\bRenderer\b/);
	expect(support).toContain("{ lang: 'en-GB' }");
	for (const property of [
		'line-height',
		'text-box',
		'text-box-trim',
		'text-box-edge',
	]) {
		const row = support
			.split(`<details id="${property}"`)[1]
			.split('</details>')[0];
		expect(row).toMatch(/data-nodes="[^"]*\bRenderer\b[^"]*\bText\b/);
		expect(row).toContain('playground.html?example=line-height');
	}
	expect(support).toMatch(/>alt<.*jsPDF: Unsupported.*Typst: Supported/);
	for (const [, name] of reference.matchAll(/web-support\.md#([\w-]+)/g)) {
		expect(support).toContain(`<option>${name}</option>`);
	}
	// Column's mutually exclusive gap options and Link's intersection type
	// must both survive the TypeScript extraction.
	expect(support).toMatch(/id="row-gap" data-nodes="[^"]*\bColumn\b/);
	expect(support).toMatch(/id="font-size" data-nodes="[^"]*\bLink\b/);
	expect(support).toContain('id="flex-wrap" data-nodes="Row"');
});
