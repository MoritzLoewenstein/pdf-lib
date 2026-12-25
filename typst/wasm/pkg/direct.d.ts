import type { Diagnostic } from '../../../shared/layout-diagnostics.ts';

export { default } from './compiler.js';
export function clear_layout_cache(): void;
export class Compiler {
	constructor(fonts: Uint8Array[]);
	with_fonts(fonts: Uint8Array[]): Compiler;
	free(): void;
	measure_labels_json(
		json: string,
		family: string,
		size: number,
		bold: boolean,
		italic: boolean,
	): Float64Array;
	measure_batch(
		json: string,
		lang?: string,
		files?: [string, Uint8Array][],
	): Float64Array;
	render(
		json: string,
		files: [string, Uint8Array][],
		targets: string[],
	): [
		pdf: Uint8Array,
		totalPages: number,
		warnings: Diagnostic[],
		exportMs: number,
		pages: number[],
		sizes: Float64Array,
	];
}
