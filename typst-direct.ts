import type {
	FooterOptions,
	HeaderOptions,
	MeasureOptions,
	Node,
	PageOptions,
} from './shared/index.ts';
import { withDirectCompiler } from './typst/compiler.ts';
import {
	type RendererOptions as Options,
	Renderer as Typst,
} from './typst/renderer.ts';

export type RendererOptions = Omit<Options, 'direct' | 'directWasmUrl'>;
type DirectNode = Node & { create?: never };

/** Use the native layout module without initializing the source compiler. */
export class Renderer extends Typst {
	protected override get nativeNodes() {
		return true;
	}

	constructor({ wasmUrl, ...options }: RendererOptions = {}) {
		super({ ...options, direct: true, directWasmUrl: wasmUrl });
	}

	// Narrow the inherited authoring API without wrapping each call at runtime.
	declare add: (...nodes: DirectNode[]) => this;
	declare addPage: (node: DirectNode, options?: PageOptions) => this;
	declare setHeader: (node: DirectNode, options?: HeaderOptions) => this;
	declare setFooter: (node: DirectNode, options?: FooterOptions) => this;
	declare setEndOfDocument: (node: DirectNode) => this;
	declare measure: (
		node: DirectNode,
		options?: MeasureOptions,
	) => ReturnType<Typst['measure']>;
}

export function init({ wasmUrl }: Pick<RendererOptions, 'wasmUrl'> = {}) {
	return withDirectCompiler(undefined, 'normal', wasmUrl, [], () => undefined);
}
