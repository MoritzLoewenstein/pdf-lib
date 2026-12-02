import type { PageBreakSettings } from '../shared/types.ts';
import { Node } from './Node.ts';
import type { Renderer } from './Renderer.ts';

/** A page boundary in document flow or a breakable Column. */
export class PageBreak extends Node {
	readonly skipIfEmpty: boolean;

	constructor(
		renderer: Renderer,
		{ skipIfEmpty = true }: PageBreakSettings = {},
	) {
		super(renderer);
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
