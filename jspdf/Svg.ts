import { svgSource } from '../shared/svg.ts';
import type { SvgSettings } from '../shared/types.ts';
import { Image } from './Image.ts';

export type { SvgSettings } from '../shared/types.ts';

/** Vector SVG node. jsPDF SVG rendering requires a browser and svg2pdf.js. */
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
		if (this.settings.objectFit !== 'fill')
			return this.renderer.renderSvg(this.source, x, y, width, height);
		// svg2pdf honors preserveAspectRatio. Stretch the resulting vector viewport instead.
		const natural = await this.dimensions();
		const viewport = (height * natural.width) / natural.height;
		const { doc } = this.renderer;
		doc.saveGraphicsState();
		try {
			doc.setCurrentTransformationMatrix(
				doc.Matrix(width / viewport, 0, 0, 1, x, 0),
			);
			await this.renderer.renderSvg(this.source, 0, y, viewport, height);
		} finally {
			doc.restoreGraphicsState();
		}
	}
}
