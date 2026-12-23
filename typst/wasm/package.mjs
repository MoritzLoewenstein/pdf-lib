import { copyFile, mkdir } from 'node:fs/promises';

const dist = new URL('../../dist/typst/wasm/', import.meta.url);
await mkdir(new URL('pkg/', dist), { recursive: true });
for (const file of [
	'pkg/compiler.js',
	'pkg/compiler_bg.wasm',
	'pkg/direct.js',
	'pkg/direct_bg.wasm',
	'THIRD_PARTY_NOTICES.txt',
	'RUST_LIBRARY_COPYRIGHT.html',
]) {
	try {
		await copyFile(new URL(file, import.meta.url), new URL(file, dist));
	} catch (error) {
		if (error?.code === 'ENOENT') {
			throw new Error(
				'Run `pnpm run build:typst` before building the npm package.',
				{ cause: error },
			);
		}
		throw error;
	}
}
