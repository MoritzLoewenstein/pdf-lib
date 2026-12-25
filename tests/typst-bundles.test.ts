import { resolve } from 'node:path';
import { build } from 'vite';
import { expect, it } from 'vitest';

// Check production tree shaking, including lazy chunks, before dist exists in CI.
async function browserBundle(entry: string) {
	const result = await build({
		configFile: false,
		logLevel: 'error',
		build: {
			target: 'es2022',
			write: false,
			lib: { entry: resolve(entry), formats: ['es'] },
		},
	});
	const chunks = [result].flat().flatMap((bundle) => {
		if (!('output' in bundle)) throw new Error('Expected a one-off build');
		return bundle.output.filter((item) => item.type === 'chunk');
	});
	return {
		modules: chunks.flatMap((chunk) => Object.keys(chunk.modules)).join('\n'),
		code: chunks.map((chunk) => chunk.code).join('\n'),
	};
}

it('keeps the worker protocol and remote layout out of the local browser renderer', async () => {
	const { modules, code } = await browserBundle('typst.ts');
	expect(modules).toContain('/typst/compiler.ts');
	expect(modules).not.toMatch(
		/\/typst\/(remote|source|remote-layout|remote-flex|computations)\.ts/,
	);
	expect(code).not.toMatch(/computed\.json|pdf-lib-lines/);
});

it('keeps local preflight, compiler and bundled fonts out of remote serialization', async () => {
	const { modules, code } = await browserBundle('typst-remote.ts');
	expect(code).toContain('document.json');
	expect(modules).not.toContain('/shared/font-face.ts');
	expect(modules).not.toMatch(
		/\/typst\/(renderer|local-table|compiler)\.ts|\/wasm\/|\/fonts\/|\/font-assets\.ts/,
	);
	expect(code).not.toMatch(
		/pdf-lib-body-sizes|pdf-lib-link-sizes|pdf-lib-decoration|toUint8Array|measureBox|compiler_bg\.wasm/,
	);
});
