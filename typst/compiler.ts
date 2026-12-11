import type { FontPreset } from '../shared/font-assets.ts';
import {
	bundledFontFamily,
	defaultFontPreset,
	typstFontFaces,
} from '../shared/font-assets.ts';

export { bundledFontFamily };

export interface TypstRendererOptions {
	/** Override the compiler WASM URL on first initialization. Node can resolve it locally. */
	wasmUrl?: string | URL;
	/** Additional font bytes or URLs. The bundled fonts are always available. */
	fonts?: readonly (string | Uint8Array)[];
	fontPreset?: FontPreset;
}

export interface TypstDocumentOptions {
	/** Virtual files referenced by /main.typ, for example { 'images/logo.png': bytes }. */
	files?: Record<string, string | Uint8Array>;
}

let wasm: Promise<typeof import('./wasm/pkg/compiler.js')> | undefined;

function loadWasm(wasmUrl?: string | URL) {
	wasm ??= import('./wasm/pkg/compiler.js')
		.then(async (module) => {
			const url =
				wasmUrl ?? new URL('./wasm/pkg/compiler_bg.wasm', import.meta.url);
			await module.default({
				module_or_path: (await readLocalFile(url)) ?? url,
			});
			return module;
		})
		.catch((error) => {
			wasm = undefined;
			throw error;
		});
	return wasm;
}

async function readLocalFile(url: string | URL) {
	if (!String(url).startsWith('file:') || typeof process === 'undefined')
		return;
	const fs = process.getBuiltinModule?.('node:fs/promises');
	if (fs) return fs.readFile(new URL(url));
}

async function loadFont(font: string | Uint8Array) {
	if (typeof font !== 'string') return font;
	const file = await readLocalFile(font);
	if (file) return file;
	const response = await fetch(font);
	if (!response.ok) {
		throw new Error(`Failed to load Typst font: ${font} (${response.status})`);
	}
	return new Uint8Array(await response.arrayBuffer());
}

export async function createCompiler({
	wasmUrl,
	fonts = [],
	fontPreset = defaultFontPreset,
}: TypstRendererOptions = {}) {
	const [{ Compiler }, fontData] = await Promise.all([
		loadWasm(wasmUrl),
		Promise.all([
			...fonts.map(loadFont),
			...Object.values(typstFontFaces[fontPreset]).map(async (load) =>
				Uint8Array.from(atob((await load()).default), (char) =>
					char.charCodeAt(0),
				),
			),
		]),
	]);
	const compiler = new Compiler(fontData);
	const encoder = new TextEncoder();

	function compile(
		source: string,
		document?: TypstDocumentOptions,
	): Promise<Uint8Array>;
	function compile<T>(
		source: string,
		document: TypstDocumentOptions,
		selector: string,
	): Promise<T[]>;
	async function compile(
		source: string,
		{ files = {} }: TypstDocumentOptions = {},
		selector?: string,
	) {
		const virtualFiles = Object.entries(files).map(
			([name, data]): [string, Uint8Array] => {
				const path = name.startsWith('/') ? name : `/${name}`;
				if (
					path === '/main.typ' ||
					path.includes('\\') ||
					path
						.slice(1)
						.split('/')
						.some((part) => !part || part === '.' || part === '..')
				) {
					throw new Error(`Invalid virtual Typst file path: ${name}`);
				}
				return [path, typeof data === 'string' ? encoder.encode(data) : data];
			},
		);
		return selector === undefined
			? compiler.compile(source, virtualFiles)
			: compiler.compile(source, virtualFiles, selector);
	}
	return compile;
}

/** Create a reusable WASM renderer for trusted Typst source. */
export async function createTypstRenderer(options?: TypstRendererOptions) {
	const compile = await createCompiler(options);
	return (
		source: string,
		document?: TypstDocumentOptions,
	): Promise<Uint8Array> => compile(source, document);
}

const defaultCompilers = new Map<
	FontPreset,
	ReturnType<typeof createCompiler>
>();

export function getDefaultCompiler(fontPreset = defaultFontPreset) {
	let compiler = defaultCompilers.get(fontPreset);
	if (!compiler) {
		compiler = createCompiler({ fontPreset }).catch((error) => {
			defaultCompilers.delete(fontPreset);
			throw error;
		});
		defaultCompilers.set(fontPreset, compiler);
	}
	return compiler;
}

/** Compile Typst source using the default renderer. For a browser WASM URL, use createTypstRenderer. */
export async function renderTypst(
	source: string,
	options?: TypstDocumentOptions,
): Promise<Uint8Array> {
	return (await getDefaultCompiler())(source, options);
}
