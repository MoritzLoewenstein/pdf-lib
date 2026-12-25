import type { FontPreset } from '../shared/font-assets.ts';
import {
	bundledFontFamily,
	defaultFontPreset,
	staticFontFaces,
	typstFontFaces,
} from '../shared/font-assets.ts';
import { typstFontInfo } from '../shared/font-face.ts';
import { loadFont, readLocalFile } from '../shared/font-source.ts';
import type { Diagnostic } from '../shared/layout-diagnostics.ts';

export { bundledFontFamily };

export interface TypstRendererOptions {
	/** Override the compiler WASM URL on first initialization. Node can resolve it locally. */
	wasmUrl?: string | URL;
	/** Additional font bytes or URLs. Supplied Source Sans 3 faces replace matching bundled faces. */
	fonts?: readonly (string | Uint8Array)[];
	fontPreset?: FontPreset;
}

export interface TypstDocumentOptions {
	/** Virtual files referenced by /main.typ, for example { 'images/logo.png': bytes }. */
	files?: Record<string, string | Uint8Array>;
}

interface CompileOptions extends TypstDocumentOptions {
	metrics?: {
		typstCompilerCalls: number;
		typstCompilerMs: number;
		typstExportMs: number;
	};
}

function wasmLoader<
	T extends { default: typeof import('./wasm/pkg/compiler.js').default },
>(load: () => Promise<T>, defaultUrl: () => URL) {
	let wasm: Promise<T> | undefined;
	return (wasmUrl?: string | URL) => {
		if (wasm) return wasm;
		const url = wasmUrl ?? defaultUrl();
		// Fetch alongside the bindings. Pass the response through for streaming
		// compilation instead of buffering the entire module in JavaScript.
		wasm = Promise.all([
			load(),
			readLocalFile(url).then(async (file) => file ?? fetch(url)),
		])
			.then(async ([module, input]) => {
				await module.default({ module_or_path: input });
				return module;
			})
			.catch((error) => {
				wasm = undefined;
				throw error;
			});
		return wasm;
	};
}

const loadWasm = wasmLoader(
	() => import('./wasm/pkg/compiler.js'),
	() => new URL('./wasm/pkg/compiler_bg.wasm', import.meta.url),
);
const loadDirect = wasmLoader(
	() => import('./wasm/pkg/direct.js'),
	() => new URL('./wasm/pkg/direct_bg.wasm', import.meta.url),
);

export type BundledStyles = 'none' | 'normal' | 'italic' | 'both';

function fontOverrides(supplied: Uint8Array[]) {
	const faces = supplied.flatMap(typstFontInfo);
	return new Set(
		faces
			.filter(
				(face) =>
					face.typstFamily.toLowerCase() === bundledFontFamily.toLowerCase(),
			)
			.flatMap((face) => face.variants),
	);
}

async function compilerFonts(
	fonts: readonly (string | Uint8Array)[],
	preset: FontPreset,
	styles: BundledStyles,
) {
	const supplied = await Promise.all(fonts.map((font) => loadFont(font)));
	if (preset === 'none')
		return { bytes: supplied, overrides: new Set<string>() };
	const overrides = fontOverrides(supplied);
	const bundled = [];
	// Typst prefers a variable font over an equally close static face, regardless of load order.
	for (const [regular, bold] of [
		['normal', 'bold'],
		['italic', 'bolditalic'],
	] as const) {
		if (styles !== 'both' && styles !== regular) continue;
		if (!overrides.has(regular) && !overrides.has(bold)) {
			bundled.push(typstFontFaces[preset][regular]);
		} else {
			for (const variant of [regular, bold]) {
				if (!overrides.has(variant))
					bundled.push(staticFontFaces[preset][variant]);
			}
		}
	}
	const fallback = await Promise.all(
		bundled.map(async (load) => Uint8Array.fromBase64((await load()).default)),
	);
	return {
		bytes: [...supplied, ...fallback],
		overrides,
	};
}

const directCompilers = new Map<
	string,
	Promise<{
		compiler: import('./wasm/pkg/direct.js').Compiler;
		overrides: Set<string>;
	}>
>();

/** @internal */
export async function withDirectCompiler<T>(
	preset = defaultFontPreset,
	styles: BundledStyles,
	wasmUrl: string | URL | undefined,
	fonts: Uint8Array[],
	run: (
		compiler: import('./wasm/pkg/direct.js').Compiler,
		overrides: Set<string>,
	) => T,
) {
	// Reuse only the bundled font book. Replacing a bundled variant changes
	// the fallback selection, so build that document's book independently.
	const replacesFace =
		preset !== 'none' && fonts.length > 0 && fontOverrides(fonts).size > 0;
	const key = `${preset}:${styles}`;
	let pending = replacesFace ? undefined : directCompilers.get(key);
	if (!pending) {
		pending = Promise.all([
			loadDirect(wasmUrl),
			compilerFonts(replacesFace ? fonts : [], preset, styles),
		])
			.then(([module, fonts]) => ({
				compiler: new module.Compiler(fonts.bytes),
				overrides: fonts.overrides,
			}))
			.catch((error) => {
				if (!replacesFace) directCompilers.delete(key);
				throw error;
			});
		if (!replacesFace) directCompilers.set(key, pending);
	}
	const { compiler: base, overrides } = await pending;
	const compiler =
		fonts.length && !replacesFace ? base.with_fonts(fonts) : base;
	try {
		return run(compiler, overrides);
	} finally {
		if (fonts.length) compiler.free();
	}
}

// Both WASM modules are synchronous and shared across renderers.
export function timed<T extends unknown[]>(
	metrics: CompileOptions['metrics'],
	run: () => T,
	query = false,
) {
	const start = performance.now();
	let exportMs = 0;
	try {
		const result = run();
		if (!query) exportMs = result[3] as number;
		return result;
	} catch (error) {
		if (
			error instanceof Error &&
			'typstExportMs' in error &&
			typeof error.typstExportMs === 'number'
		)
			exportMs = error.typstExportMs;
		throw error;
	} finally {
		if (metrics) {
			metrics.typstCompilerCalls++;
			metrics.typstCompilerMs += Math.max(
				0,
				performance.now() - start - exportMs,
			);
			metrics.typstExportMs += exportMs;
		}
	}
}

export async function createCompiler(
	{
		wasmUrl,
		fonts = [],
		fontPreset = defaultFontPreset,
	}: TypstRendererOptions = {},
	styles: BundledStyles = 'both',
) {
	const [{ Compiler }, fontData] = await Promise.all([
		loadWasm(wasmUrl),
		compilerFonts(fonts, fontPreset, styles),
	]);
	const compiler = new Compiler(fontData.bytes);
	const encoder = new TextEncoder();

	function compile(
		source: string,
		document?: CompileOptions,
	): Promise<
		[
			pdf: Uint8Array,
			totalPages: number,
			warnings: Diagnostic[],
			exportMs: number,
		]
	>;
	function compile<T>(
		source: string,
		document: CompileOptions,
		selector: string,
	): Promise<T[]>;
	async function compile(
		source: string,
		{ files = {}, metrics }: CompileOptions = {},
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
		if (selector !== undefined)
			return timed(
				metrics,
				() => compiler.compile(source, virtualFiles, selector),
				true,
			);
		return timed(metrics, () => compiler.compile(source, virtualFiles));
	}
	return {
		compile,
		measureLabels: labelMeasurer(compiler),
		overrides: fontData.overrides,
	};
}

/** @internal */
export function labelMeasurer(
	compiler:
		| import('./wasm/pkg/compiler.js').Compiler
		| import('./wasm/pkg/direct.js').Compiler,
) {
	return function measureLabels(
		labels: Set<string>,
		size: number,
		bold = false,
		italic = false,
		width?: number,
		leading = 0,
	) {
		const values =
			'measure_labels_json' in compiler
				? compiler.measure_labels_json(
						JSON.stringify([...labels]),
						bundledFontFamily,
						size,
						bold,
						italic,
					)
				: compiler.measure_labels(
						[...labels],
						bundledFontFamily,
						size,
						bold,
						italic,
						width,
						leading,
					);
		const sizes = new Map<string, { width: number; height: number }>();
		let i = 0;
		for (const label of labels)
			sizes.set(label, { width: values[i++], height: values[i++] });
		return sizes;
	};
}

/** Create a reusable WASM renderer for trusted Typst source. */
export async function createTypstRenderer(options?: TypstRendererOptions) {
	const { compile } = await createCompiler(options);
	return async (
		source: string,
		document?: TypstDocumentOptions,
	): Promise<Uint8Array> => (await compile(source, document))[0];
}

const defaultCompilers = new Map<string, ReturnType<typeof createCompiler>>();

export function getDefaultCompiler(
	fontPreset = defaultFontPreset,
	styles: BundledStyles = 'both',
) {
	const key = `${fontPreset}:${styles}`;
	let compiler = defaultCompilers.get(key);
	if (!compiler) {
		compiler = createCompiler({ fontPreset }, styles).catch((error) => {
			defaultCompilers.delete(key);
			throw error;
		});
		defaultCompilers.set(key, compiler);
	}
	return compiler;
}

let warmup: Promise<void> | undefined;

/** Warm up Typst and the default upright font before the first document. */
export function init({ wasmUrl }: Pick<TypstRendererOptions, 'wasmUrl'> = {}) {
	warmup ??= loadWasm(wasmUrl)
		.then(async () => {
			const { compile } = await getDefaultCompiler(defaultFontPreset, 'normal');
			// Exercise text layout and PDF export, which are still cold after WASM loads.
			await compile(`#set text(font: "${bundledFontFamily}")\nHello`);
		})
		.catch((error) => {
			warmup = undefined;
			throw error;
		});
	return warmup;
}

/** Compile Typst source using the default renderer. For a browser WASM URL, use createTypstRenderer. */
export async function renderTypst(
	source: string,
	options?: TypstDocumentOptions,
): Promise<Uint8Array> {
	const { compile } = await getDefaultCompiler();
	return (await compile(source, options))[0];
}
