import type { Diagnostic } from '../../../shared/layout-diagnostics.ts';

export default function init(options: {
	module_or_path: string | URL | Uint8Array | Response;
}): Promise<unknown>;
export function clear_layout_cache(): void;
export class Compiler {
	constructor(fonts: Uint8Array[]);
	with_fonts(fonts: Uint8Array[]): Compiler;
	free(): void;
	measure_node(
		json: string,
		width: number,
		lang?: string,
		files?: [string, Uint8Array][],
	): Float64Array;
	render(
		json: string,
		files: [string, Uint8Array][],
	): [
		pdf: Uint8Array,
		totalPages: number,
		warnings: Diagnostic[],
		exportMs: number,
	];
}
