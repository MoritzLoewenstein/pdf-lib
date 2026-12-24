import { withDirectCompiler } from './typst/compiler.ts';
import {
	type RendererOptions as Options,
	Renderer as Typst,
} from './typst/renderer.ts';

export type RendererOptions = Omit<Options, 'direct' | 'directWasmUrl'>;

/** Use the native layout module without initializing the source compiler. */
export class Renderer extends Typst {
	protected override get nativeNodes() {
		return true;
	}

	constructor({ wasmUrl, ...options }: RendererOptions = {}) {
		super({ ...options, direct: true, directWasmUrl: wasmUrl });
	}
}

export function init({ wasmUrl }: Pick<RendererOptions, 'wasmUrl'> = {}) {
	return withDirectCompiler(undefined, 'normal', wasmUrl, [], () => undefined);
}
