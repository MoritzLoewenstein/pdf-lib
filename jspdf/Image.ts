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
	constructor(renderer: Renderer, image: string, settings: ImageSettings = {}) {
		const explicitWidth = settings.width;
		const explicitHeight = settings.height;
		const hasMaxBounds =
			settings.maxWidth !== undefined || settings.maxHeight !== undefined;
		super(renderer, settings as NodeSettings);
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
			typeof this.settings.height === 'number' ? this.settings.height : 0;
		return this.renderer.toPDFUnit(height);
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
		const width = this.settings.width as ImageDimension | undefined;
		const height = this.settings.height as ImageDimension | undefined;
		const maxWidth =
			typeof this.settings.maxWidth === 'number'
				? this.settings.maxWidth
				: null;
		const maxHeight =
			typeof this.settings.maxHeight === 'number'
				? this.settings.maxHeight
				: null;
		const widthAuto = width === 'auto';
		const heightAuto = height === 'auto';
		const needsAutoResolution = widthAuto || heightAuto;
		const needsFitToMaxBounds = maxWidth !== null || maxHeight !== null;

		if (!needsAutoResolution && !needsFitToMaxBounds) return;

		const { width: imageWidth, height: imageHeight } = await this.dimensions();

		if (imageWidth <= 0 || imageHeight <= 0) {
			throw new Error('Image dimensions must be greater than zero.');
		}

		const aspectRatio = imageWidth / imageHeight;
		let resolvedWidth = typeof width === 'number' ? width : null;
		let resolvedHeight = typeof height === 'number' ? height : null;

		if (needsAutoResolution) {
			if (widthAuto && heightAuto) {
				resolvedWidth = imageWidth;
				resolvedHeight = imageHeight;
			} else if (widthAuto && resolvedHeight !== null) {
				resolvedWidth = resolvedHeight * aspectRatio;
			} else if (heightAuto && resolvedWidth !== null) {
				resolvedHeight = resolvedWidth / aspectRatio;
			} else {
				if (widthAuto) resolvedWidth = imageWidth;
				if (heightAuto) resolvedHeight = imageHeight;
			}
		}

		if (needsFitToMaxBounds) {
			if (maxWidth !== null && maxWidth <= 0) {
				throw new Error('Image maxWidth must be greater than zero.');
			}
			if (maxHeight !== null && maxHeight <= 0) {
				throw new Error('Image maxHeight must be greater than zero.');
			}

			let fitWidth = resolvedWidth;
			let fitHeight = resolvedHeight;
			if (fitWidth === null && fitHeight === null) {
				fitWidth = imageWidth;
				fitHeight = imageHeight;
			} else if (fitWidth === null && fitHeight !== null) {
				fitWidth = fitHeight * aspectRatio;
			} else if (fitHeight === null && fitWidth !== null) {
				fitHeight = fitWidth / aspectRatio;
			}

			if (fitWidth !== null && fitHeight !== null) {
				const widthScale =
					maxWidth !== null ? maxWidth / fitWidth : Number.POSITIVE_INFINITY;
				const heightScale =
					maxHeight !== null ? maxHeight / fitHeight : Number.POSITIVE_INFINITY;
				const scale = Math.min(widthScale, heightScale, 1);
				resolvedWidth = fitWidth * scale;
				resolvedHeight = fitHeight * scale;
			}
		}

		if (resolvedWidth !== null) this.settings.width = resolvedWidth;
		if (resolvedHeight !== null) this.settings.height = resolvedHeight;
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
		const width =
			typeof this.settings.width === 'number'
				? this.settings.width
				: this.width;
		const height =
			typeof this.settings.height === 'number' ? this.settings.height : 0;
		await super.render(x, y, lastElementOfDocument);
		await this.draw(
			x,
			y,
			this.renderer.toPDFUnit(width),
			this.renderer.toPDFUnit(height),
		);
	}
}
