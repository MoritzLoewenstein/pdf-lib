import { addImageComparisons } from './image-comparison.ts';
import type { PdfTestCase } from './types.ts';

export const imageAutoSizeCase: PdfTestCase = {
	name: 'image-auto-size',
	description: 'Auto-sized images against frames of their expected dimensions.',
	build(engine, renderer) {
		addImageComparisons(
			engine,
			renderer,
			'Image auto-size',
			'Compare each image with the blue frame. Only a thin, even inset should remain; no image should be cropped or stretched.',
			[
				{
					label: 'Logo / width 220, height auto',
					file: 'logo.png',
					settings: { width: 220, height: 'auto' },
					frame: [220, (220 * 48) / 304],
					expect:
						'220 × 34.74 pt. The 304:48 source ratio determines the height.',
				},
				{
					label: 'Logo / width auto, height 36',
					file: 'logo.png',
					settings: { width: 'auto', height: 36 },
					frame: [228, 36],
					expect:
						'228 × 36 pt. Slightly wider than the first logo, with the same proportions.',
				},
				{
					label: 'Square / width 180, height auto',
					file: 'test.png',
					settings: { width: 180, height: 'auto' },
					frame: [180, 180],
					expect:
						'180 × 180 pt. All four edges of the square source remain visible.',
				},
				{
					label: 'Logo / both dimensions auto',
					file: 'logo.png',
					settings: { width: 'auto', height: 'auto' },
					frame: [304, 48],
					expect:
						'304 × 48 pt. The two intrinsic dimensions are used unchanged.',
				},
			],
		);
	},
};
