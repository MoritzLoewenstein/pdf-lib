import type { FontPreset } from '../shared/font-assets.ts';
import {
	bundledFontFamily,
	defaultFontPreset,
	staticFontFaces,
	typstFontFaces,
} from '../shared/font-assets.ts';
import { typstFontInfo } from '../shared/font-face.ts';
import { readLocalFile } from '../shared/font-source.ts';

interface CompileOptions {
	metrics?: {
		typstCompilerCalls: number;
		typstCompilerMs: number;
		typstExportMs: number;
	};
}

let wasm: Promise<typeof import('./wasm/pkg/direct.js')> | undefined;
function loadDirect(wasmUrl?: string | URL) {
	if (wasm) return wasm;
	const url = wasmUrl ?? new URL('./wasm/pkg/direct_bg.wasm', import.meta.url);
	// Fetch alongside the bindings and keep streaming compilation in browsers.
	wasm = Promise.all([
		import('./wasm/pkg/direct.js'),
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
}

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
	fonts: Uint8Array[],
	preset: FontPreset,
	styles: BundledStyles,
) {
	const supplied = fonts;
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

export function timed<T extends unknown[]>(
	metrics: CompileOptions['metrics'],
	run: () => T,
) {
	const start = performance.now();
	let exportMs = 0;
	try {
		const result = run();
		exportMs = result[3] as number;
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
