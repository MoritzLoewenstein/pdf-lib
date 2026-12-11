import { fitImageSize } from '../shared/image-size.ts';
import { pointSettings } from '../shared/length.ts';
import type { ImageSettings, NodeSettings } from '../shared/types.ts';
import { Node } from './Node.ts';
import type { Renderer } from './Renderer.ts';

type ImageDimension = number | 'auto';

export type { ImageSettings } from '../shared/types.ts';

/**
 * @class Image
 * @description Image node for rendering images.
 */
export class Image extends Node {
	protected readonly source: string;
	#size?: { width: number; height: number };
	constructor(renderer: Renderer, image: string, settings: ImageSettings = {}) {
		const explicitWidth = pointSettings(settings, 'width').width;
		const { height: explicitHeight, ...nodeSettings } = pointSettings(
			settings,
			'height',
		);
		const hasMaxBounds =
			settings.maxWidth !== undefined || settings.maxHeight !== undefined;
		super(renderer, nodeSettings as NodeSettings);
		this.source = image;
		const imageSettings = this.settings as {
			width?: ImageDimension;
			height?: ImageDimension;
			type?: string;
		};
		imageSettings.type = settings.type || 'PNG';
		imageSettings.width =
			explicitWidth ?? (hasMaxBounds ? 'auto' : imageSettings.width);
		imageSettings.height = explicitHeight ?? (hasMaxBounds ? 'auto' : 100);
	}

	get height(): number {
		const height =
			this.#size?.height ??
			(typeof this.settings.height === 'number' ? this.settings.height : 0);
		return this.renderer.toPDFUnit(height);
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
			this.settings.type,
			x,
			y,
			width,
			height,
		);
	}

	async prepareForRender(): Promise<void> {
		this.#size = await fitImageSize(
			this.settings.width as ImageDimension,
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
			x + this.renderer.toPDFUnit(left),
			y + this.renderer.toPDFUnit(top),
			this.renderer.toPDFUnit(this.innerWidth),
			this.height - this.renderer.toPDFUnit(this.totalInsetY),
		);
	}
}
