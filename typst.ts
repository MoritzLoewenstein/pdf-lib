import { withDirectCompiler } from './typst/compiler.ts';
import type { RendererOptions } from './typst/document.ts';

export { Renderer } from './typst/renderer.ts';
export type { RendererOptions };

export function init({ wasmUrl }: Pick<RendererOptions, 'wasmUrl'> = {}) {
	return withDirectCompiler(undefined, 'normal', wasmUrl, [], () => undefined);
}
