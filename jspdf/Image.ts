import { fitImageSize, imagePlacement } from '../shared/image-size.ts';
import { relativePoints } from '../shared/length.ts';
import { imageSettings, type Resolved } from '../shared/node-settings.ts';
import type { ImageSettings } from '../shared/types.ts';
import { Node } from './Node.ts';

export type { ImageSettings } from '../shared/types.ts';

/**
 * @class Image
 * @description Image node for rendering images.
 */
export class Image extends Node {
	declare settings: Resolved<ImageSettings, 'width' | 'height'>;
	protected readonly source: string;
	#size?: { width: number; height: number };
	constructor(image: string, settings: ImageSettings = {}) {
		const { width, height, box } = imageSettings(settings);
		super(box);
		this.source = image;
		this.settings.width = width;
		this.settings.height = height;
	}

	get height(): number {
		const height =
			this.#size?.height ??
			(typeof this.settings.height === 'number' ? this.settings.height : 0);
		return Math.max(this.minHeight, height);
	}

	get width(): number {
		return this.#size?.width ?? super.width;
	}

	protected async dimensions(): Promise<{ width: number; height: number }> {
		return this.settings.info ?? this.renderer.getImageDimensions(this.source);
	}

	protected async draw(
		x: number,
		y: number,
		width: number,
		height: number,
	): Promise<void> {
		await this.renderer.renderImage(this.source, x, y, width, height);
	}

	protected preload() {
		return this.renderer.preloadImage(this.source);
	}

	async prepareForRender(): Promise<void> {
		await this.#fit();
		if (
			!this.measurementOnly &&
			this.settings.width !== 'auto' &&
			this.settings.height !== 'auto'
		)
			await this.preload();
	}

	async #fit() {
		this.#size = await fitImageSize(
			this.settings.width === 'auto'
				? 'auto'
				: relativePoints(this.settings.width, this.availableWidth),
			this.settings.height,
			this.maxWidth,
			this.settings.maxHeight ?? Infinity,
			() => this.dimensions(),
			{ width: this.totalInsetX, height: this.totalInsetY },
			this.settings,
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
		if (!this.#size) await this.#fit();
		await super.render(x, y, lastElementOfDocument);
		const { left, top } = this.insets;
		x += left;
		y += top;
		const width = this.innerWidth;
		const height =
			(this.settings.objectFit
				? Math.min(
						this.renderedAtHeight ?? this.height,
						this.settings.maxHeight ?? Infinity,
					)
				: this.height) - this.totalInsetY;
		const art = await imagePlacement(this.settings, width, height, () =>
			this.dimensions(),
		);
		const { doc } = this.renderer;
		if (art.clip) doc.saveGraphicsState();
		try {
			if (art.clip) doc.rect(x, y, width, height, null).clip().discardPath();
			await this.draw(x + art.x, y + art.y, art.width, art.height);
		} finally {
			if (art.clip) doc.restoreGraphicsState();
		}
	}
}
