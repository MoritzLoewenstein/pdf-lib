import { addImageComparisons } from './image-comparison.ts';
import type { PdfTestCase } from './types.ts';

export const imageMaxFitCase: PdfTestCase = {
	name: 'image-max-fit',
	description: 'Width, height, and no-upscaling limits against visible bounds.',
	build(renderer) {
		addImageComparisons(
			renderer,
			'Image size limits',
			'The frames show the limits. Green space shows unused room.',
			'#00574c',
			'#bdf3d3',
			'≤',
			[
				{
					label: 'Fit within 140 × 68',
					file: 'logo.png',
					settings: { maxWidth: 140, maxHeight: 68 },
					frame: [140, 68],
					expect:
						'140 × 22.11 pt. Width wins. The logo reaches the right inset and leaves room below.',
				},
				{
					label: 'Fit within 240 × 28',
					file: 'logo.png',
					settings: {
						width: 260,
						height: 'auto',
						maxWidth: 240,
						maxHeight: 28,
					},
					frame: [240, 28],
					expect:
						'177.33 × 28 pt. Height wins. The 260 pt logo shrinks to fit, leaving room on the right.',
				},
				{
					label: 'Max width 180',
					file: 'fold.png',
					settings: { width: 'auto', height: 'auto', maxWidth: 180 },
					frame: [180, 180],
					expect:
						'180 × 180 pt. There is no height limit; the square itself determines the reference height.',
				},
				{
					label: 'Fit within 300 × 80',
					file: 'logo.png',
					settings: { width: 90, height: 30, maxWidth: 300, maxHeight: 80 },
					frame: [300, 80],
					expect:
						'90 × 30 pt. No upscaling. The explicit 3:1 shape stays small even with space to spare.',
				},
			],
		);
	},
};
