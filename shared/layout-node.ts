import { boxInsets, resolveBorders } from './borders.ts';
import type { Diagnostic } from './layout-diagnostics.ts';
import { relativePoints } from './length.ts';
import { nodeSettings, type Resolved } from './node-settings.ts';
import type { ColumnSettings, NodeSettings, TextSettings } from './types.ts';

/** Mutable state for one placement or page fragment. */
export abstract class LayoutNode<
	R extends { contentWidth: number },
	N extends LayoutNode<R, N>,
> {
	#renderer?: R;
	#parent: N | null = null;
	fixedHeight: number;
	minHeight: number;
	settings: Resolved;
	readonly borders;
	readonly insets;
	protected readonly totalInsetX: number;
	readonly totalInsetY: number;
	/** @internal */
	warnings?: Diagnostic[];
	/** @internal */
	measurementWidth?: number;
	/** @internal This placement only supplies dimensions, never artwork. */
	measurementOnly = false;

	constructor(input?: NodeSettings);
	/** @internal */
	constructor(input: TextSettings | ColumnSettings);
	constructor(input: TextSettings | ColumnSettings = {}) {
		this.settings = nodeSettings(input);
		// Flex and pagination resize the box, but its absolute insets stay fixed.
		this.borders = resolveBorders(this.settings);
		this.insets = boxInsets(this.settings, this.borders);
		this.totalInsetX = this.insets.left + this.insets.right;
		this.totalInsetY = this.insets.top + this.insets.bottom;
		this.fixedHeight =
			typeof this.settings.height === 'number' ? this.settings.height : -1;
		this.minHeight = this.settings.minHeight ?? 0;
	}

	get renderer(): R {
		if (!this.#renderer)
			throw new Error(
				'Attach the node to a renderer before measuring or rendering it.',
			);
		return this.#renderer;
	}

	get maxWidth(): number {
		const cap = this.settings.maxWidth;
		return typeof cap === 'string'
			? relativePoints(cap, this.availableWidth)
			: (cap ?? this.measurementWidth ?? this.renderer.contentWidth);
	}
	protected get availableWidth(): number {
		return (
			this.parent?.innerWidth ??
			this.measurementWidth ??
			this.renderer.contentWidth
		);
	}

	get innerWidth(): number {
		return this.width - this.totalInsetX;
	}

	get width(): number {
		const width = this.settings.width;
		if (typeof width === 'number') return Math.min(width, this.maxWidth);
		const available = this.availableWidth;
		return Math.min(
			width === undefined || width === 'fit-content' || width === 'auto'
				? available
				: relativePoints(width, available),
			this.maxWidth,
		);
	}

	/** @internal */
	attach(renderer: R): this {
		if (this.#renderer === renderer) return this;
		if (this.#renderer)
			throw new Error(
				'This node belongs to a different renderer. Create a fresh node for each document.',
			);
		this.#renderer = renderer;
		this.onAttach(renderer);
		for (const child of this.layoutChildren) child.attach(renderer);
		return this;
	}

	protected onAttach(_renderer: R): void {}

	setParent(parent: N): this {
		if (parent.#renderer) this.attach(parent.#renderer);
		else if (this.#renderer)
			throw new Error(
				'Cannot move an attached node into a detached container. Create a fresh node for each placement.',
			);
		this.#parent = parent;
		return this;
	}

	get parent(): N | null {
		return this.#parent;
	}

	/** Direct children of this layout placement. */
	get layoutChildren(): readonly N[] {
		return [];
	}
}
