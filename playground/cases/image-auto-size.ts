import { addImageComparisons } from './image-comparison.ts';
import type { PdfTestCase } from './types.ts';

export const imageAutoSizeCase: PdfTestCase = {
	name: 'image-auto-size',
	description: 'Auto-sized images against frames of their expected dimensions.',
	build(renderer) {
		addImageComparisons(
			renderer,
			'Automatic image sizing',
			'Each frame predicts the image size. Look for a thin, even inset.',
			'#163fac',
			'#dceaff',
			'1:1',
			[
				{
					label: 'Width 220 × auto',
					file: 'logo.png',
					settings: { width: 220, height: 'auto' },
					frame: [220, (220 * 3) / 19],
					expect:
						'220 × 34.74 pt. The 19:3 source ratio determines the height.',
				},
				{
					label: 'Auto × height 36',
					file: 'logo.png',
					settings: { width: 'auto', height: 36 },
					frame: [228, 36],
					expect:
						'228 × 36 pt. Slightly wider than the first logo, with the same proportions.',
				},
				{
					label: 'Width 180 × auto',
					file: 'fold.png',
					settings: { width: 180, height: 'auto' },
					frame: [180, 180],
					expect:
						'180 × 180 pt. All four corner marks should be visible on the square print.',
				},
				{
					label: 'Auto × auto, max 304',
					file: 'logo.png',
					settings: { width: 'auto', height: 'auto', maxWidth: 304 },
					frame: [304, 48],
					expect:
						'304 × 48 pt. The 1216 × 192 px source fits the frame without changing proportions.',
				},
			],
		);
	},
};
