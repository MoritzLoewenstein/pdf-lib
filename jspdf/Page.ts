import { pointSettings } from '../shared/length.ts';
import type { PageSettings } from '../shared/types.ts';
import { Column } from './Column.ts';
import type { Renderer } from './Renderer.ts';

/** A top-level column occupying exactly one page. */
export class Page extends Column {
	readonly size: NonNullable<PageSettings['size']>;

	constructor(renderer: Renderer, settings: PageSettings = {}) {
		super(renderer, { ...settings });
		this.size = settings.size ?? 'a4';
		this.settings.width = pointSettings(settings, 'width').width;
	}

	get splittable(): boolean {
		return false;
	}

	get width(): number {
		return Math.min(
			typeof this.settings.width === 'number'
				? this.settings.width
				: this.renderer.contentWidth,
			this.maxWidth,
		);
	}
}
