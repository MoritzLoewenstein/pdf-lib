import { fitImageSize } from '../shared/image-size.ts';
import { imageSettings, type Resolved } from '../shared/node-settings.ts';
import type { ImageSettings } from '../shared/types.ts';
import { Node } from './Node.ts';
import type { Renderer } from './Renderer.ts';

export type { ImageSettings } from '../shared/types.ts';

/**
 * @class Image
 * @description Image node for rendering images.
 */
export class Image extends Node {
	declare settings: Resolved<ImageSettings, 'width' | 'height'>;
	protected readonly source: string;
	#size?: { width: number; height: number };
	constructor(renderer: Renderer, image: string, settings: ImageSettings = {}) {
		const { width, height, ...box } = imageSettings(settings);
		super(renderer, box);
		this.source = image;
		this.settings.width = width;
		this.settings.height = height;
	}

	get height(): number {
		const height =
			this.#size?.height ??
			(typeof this.settings.height === 'number' ? this.settings.height : 0);
		return height;
	}

	get width(): number {
		return this.#size?.width ?? super.width;
	}

	protected async dimensions(): Promise<{ width: number; height: number }> {
		return this.renderer.getImageDimensions(this.source);
	}

	protected async draw(
		x: number,
		y: number,
		width: number,
		height: number,
	): Promise<void> {
		await this.renderer.renderImage(
			this.source,
			this.settings.type ?? 'PNG',
			x,
			y,
			width,
			height,
		);
	}

	async prepareForRender(): Promise<void> {
		this.#size = await fitImageSize(
			this.settings.width,
			this.settings.height,
			this.maxWidth,
			this.settings.maxHeight ?? Infinity,
			() => this.dimensions(),
			{ width: this.totalInsetX, height: this.totalInsetY },
		);
	}

	/**
	 *
	 * @param {Number} x x offset of the rendering
	 * @param {Number} y y offset of the rendering
	 * @param {Boolean} lastElementOfDocument is this the last element of the document
	 * @async
	 */
	async render(
		x: number,
		y: number,
		lastElementOfDocument = false,
	): Promise<void> {
		await this.prepareForRender();
		await super.render(x, y, lastElementOfDocument);
		const { left, top } = this.insets;
		await this.draw(
			x + left,
			y + top,
			this.innerWidth,
			this.height - this.totalInsetY,
		);
	}
}
