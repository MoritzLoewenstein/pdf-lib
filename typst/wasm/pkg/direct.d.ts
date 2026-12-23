import type { Diagnostic } from '../../../shared/layout-diagnostics.ts';

export { default } from './compiler.js';
export class Compiler {
	constructor(fonts: Uint8Array[]);
	render(
		json: string,
	): [
		pdf: Uint8Array,
		totalPages: number,
		warnings: Diagnostic[],
		exportMs: number,
	];
}
