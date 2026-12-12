import type { PageBreakSettings } from '../shared/types.ts';
import { Node } from './Node.ts';

/** A page boundary in document flow or a breakable Column. */
export class PageBreak extends Node {
	readonly skipIfEmpty: boolean;

	constructor({ skipIfEmpty = true }: PageBreakSettings = {}) {
		super();
		this.skipIfEmpty = skipIfEmpty;
	}

	get emptyFlowBox(): boolean {
		return false;
	}

	async render(): Promise<void> {
		throw new Error(
			'PageBreak is only supported in document flow, not fixed pages or decorations.',
		);
	}
}
