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

export type BundledStyles = 'none' | 'normal' | 'italic' | 'both';

async function compilerFonts(
	fonts: readonly (string | Uint8Array)[],
	preset: FontPreset,
	styles: BundledStyles,
) {
	const supplied = await Promise.all(fonts.map((font) => loadFont(font)));
	if (preset === 'none')
		return { bytes: supplied, overrides: new Set<string>() };
	const faces = supplied.flatMap(typstFontInfo);
	const overrides = new Set(
		faces
			.filter(
				(face) =>
					face.typstFamily.toLowerCase() === bundledFontFamily.toLowerCase(),
			)
			.flatMap((face) => face.variants),
	);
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
		// The WASM call is synchronous. Keep counters on the render, since compilers are shared.
		const start = performance.now();
		let exportMs = 0;
		try {
			if (selector !== undefined)
				return compiler.compile(source, virtualFiles, selector);
			const result = compiler.compile(source, virtualFiles);
			exportMs = result[3];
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
	return {
		compile,
		measureLabels(
			labels: Set<string>,
			size: number,
			bold = false,
			italic = false,
			width?: number,
			leading = 0,
		) {
			const values = compiler.measure_labels(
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
		},
		overrides: fontData.overrides,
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
