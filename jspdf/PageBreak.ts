import type { PageBreakSettings } from '../shared/types.ts';
import { Node } from './Node.ts';
import type { Renderer } from './Renderer.ts';
import { SplittableColumn } from './SplittableColumn.ts';

/** A page boundary in document flow or a SplittableColumn. */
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

	async prepareForRender(): Promise<void> {
		for (let parent = this.parent; parent; parent = parent.parent) {
			if (!(parent instanceof SplittableColumn) || parent.fixedHeight >= 0) {
				throw new Error(
					'PageBreak nesting requires only variable-height SplittableColumn ancestors.',
				);
			}
		}
	}

	async render(): Promise<void> {
		throw new Error(
			'PageBreak is only supported in document flow, not fixed pages or decorations.',
		);
	}
}
