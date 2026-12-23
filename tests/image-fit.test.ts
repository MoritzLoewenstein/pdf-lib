import { expect, it, vi } from 'vitest';
import { Image, Svg } from '../index.ts';
import { Image as PdfImage } from '../jspdf/Image.ts';
import { Renderer } from '../jspdf/Renderer.ts';
import { Row } from '../jspdf/Row.ts';
import { Svg as PdfSvg } from '../jspdf/Svg.ts';
import * as typst from '../typst/nodes.ts';
import { Renderer as TypstRenderer } from '../typst.ts';

const vector = 'tests/fixtures/vector.svg';
const raster = 'images/logo.png';

it('defaults missing image orientation to 1 and preserves explicit metadata', () => {
	const info = { format: 'JPEG', width: 240, height: 120 };
	for (const Node of [PdfImage, typst.Image]) {
		expect(new Node(raster, { info }).settings.info?.orientation).toBe(1);
		expect(
			new Node(raster, { info: { ...info, orientation: 6 } }).settings.info
				?.orientation,
		).toBe(6);
	}
});

it.each([
	['fill', 'center', 0, 0, 100, 100],
	['contain', 'bottom right', 0, 50, 100, 50],
	['cover', '25% 75%', -25, 0, 200, 100],
	['none', 'right top', -140, 0, 240, 120],
	['scale-down', 'top', 0, 0, 100, 50],
] as const)(
	'draws %s inside padding at %s',
	async (objectFit, objectPosition, x, y, w, h) => {
		const renderer = new Renderer();
		vi.spyOn(renderer, 'getImageDimensions').mockResolvedValue({
			width: 240,
			height: 120,
		});
		const draw = vi.spyOn(renderer, 'renderImage').mockResolvedValue(renderer);
		const rect = vi.spyOn(renderer.doc, 'rect');
		const clip = vi.spyOn(renderer.doc, 'clip');
		const restore = vi.spyOn(renderer.doc, 'restoreGraphicsState');
		const image = new PdfImage(raster, {
			width: 110,
			height: 110,
			padding: 5,
			objectFit,
			objectPosition,
		});
		await image.attach(renderer).render(10, 20);
		expect(draw).toHaveBeenCalledWith(raster, 15 + x, 25 + y, w, h);
		if (w > 100) {
			expect(rect).toHaveBeenCalledWith(15, 25, 100, 100, null);
			expect(clip).toHaveBeenCalledOnce();
			expect(restore).toHaveBeenCalledAfter(draw);
		} else expect(clip).not.toHaveBeenCalled();
	},
);

it('does not enlarge scale-down SVGs and centers the omitted axis', async () => {
	const renderer = new Renderer();
	const draw = vi.spyOn(renderer, 'renderSvg').mockResolvedValue();
	const svg = new PdfSvg(vector, {
		width: 400,
		height: 200,
		objectFit: 'scale-down',
		objectPosition: '25%',
	});
	await svg.attach(renderer).render(0, 0);
	expect(draw).toHaveBeenCalledWith(vector, 40, 40, 240, 120, false);
});

it('reserves the numeric flexGrow basis and centers capped artwork in the allocated width', async () => {
	const renderer = new Renderer();
	const draw = vi.spyOn(renderer, 'renderSvg').mockResolvedValue();
	const svg = new PdfSvg(vector, { width: 60, flexGrow: 1, maxHeight: 30 });
	const image = new PdfImage(raster, { flex: 1 });
	const row = new Row({ width: 300, alignItems: 'start' }).addNodes([
		svg,
		image,
	]);
	await row.attach(renderer).prepareForRender();
	await svg.render(0, 0);
	expect([svg.width, svg.height, image.width]).toEqual([180, 30, 120]);
	expect(draw).toHaveBeenCalledWith(vector, 60, 0, 60, 30, false);
});

it('keeps the same flex basis and capped width in Typst', async () => {
	const svg = new typst.Svg(vector, { width: 60, flexGrow: 1, maxHeight: 30 });
	const image = new typst.Image(raster, { flex: 1 });
	const row = new typst.Row({ width: 300, alignItems: 'start' }).addNodes([
		svg,
		image,
	]);
	await row.attach(new TypstRenderer()).prepareForRender();
	expect([svg.width, svg.height, image.width]).toEqual([180, 30, 120]);
	expect(await svg.toTypst()).toContain('dx: 60pt, dy: 0pt');
});

it('clips positioned vector and raster images in native Typst output', async () => {
	const renderer = new TypstRenderer();
	const settings = {
		objectFit: 'cover',
		objectPosition: 'right bottom',
		alt: 'Artwork',
	} as const;
	const svg = new typst.Svg(vector, settings).attach(renderer);
	await svg.prepareForRender();
	const source = await svg.toTypst();
	expect(source).toContain('clip: true');
	expect(source).toContain('dx: -100pt, dy: 0pt');
	expect(source).toContain('alt: "Artwork"');
	renderer.add(new Svg(vector, settings));
	renderer.add(new Image(raster, settings));
	const { pdf, diagnostics } = await renderer.toArrayBuffer();
	expect(diagnostics.errors).toEqual([]);
	expect(pdf).not.toBeNull();
});
