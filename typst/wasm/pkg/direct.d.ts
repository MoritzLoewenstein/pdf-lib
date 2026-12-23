import type { Diagnostic } from '../../../shared/layout-diagnostics.ts';

export { default } from './compiler.js';
export class Compiler {
	constructor(fonts: Uint8Array[]);
	free(): void;
	finish(): void;
	measure(
		json: string,
		width: number,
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
		sizes: number[],
	];
}
