import { svgSource } from '../shared/svg.ts';
import type { SvgSettings } from '../shared/types.ts';
import { Image } from './Image.ts';

export type { SvgSettings } from '../shared/types.ts';

/** Vector SVG node. */
export class Svg extends Image {
	constructor(source: string, settings: SvgSettings = {}) {
		super(svgSource(source), settings);
		if (settings.objectPosition) this.settings.objectFit ??= 'contain';
	}
	protected async dimensions() {
		return this.renderer.getSvgDimensions(this.source);
	}
	protected preload() {
		return this.renderer.preloadImage(this.source, true);
	}
	protected async draw(x: number, y: number, width: number, height: number) {
		return this.renderer.renderSvg(
			this.source,
			x,
			y,
			width,
			height,
			this.settings.objectFit === 'fill',
		);
	}
}
