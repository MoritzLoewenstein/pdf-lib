import { svgSource } from '../shared/svg.ts';
import type { SvgSettings } from '../shared/types.ts';
import { Image } from './Image.ts';
import type { Renderer } from './Renderer.ts';

export type { SvgSettings } from '../shared/types.ts';

/** Vector SVG node. jsPDF SVG rendering requires a browser and svg2pdf.js. */
export class Svg extends Image {
	constructor(renderer: Renderer, source: string, settings: SvgSettings = {}) {
		super(renderer, svgSource(source), settings);
	}
	protected async dimensions() {
		return this.renderer.getSvgDimensions(this.source);
	}
	protected async draw(x: number, y: number, width: number, height: number) {
		await this.renderer.renderSvg(this.source, x, y, width, height);
	}
}
