import { addImageComparisons } from './image-comparison.ts';
import type { PdfTestCase } from './types.ts';

export const imageMaxFitCase: PdfTestCase = {
	name: 'image-max-fit',
	description: 'Width, height, and no-upscaling limits against visible bounds.',
	build(engine, renderer) {
		addImageComparisons(
			engine,
			renderer,
			'Image max-fit',
			'The blue frames show the bounds plus a thin inset. Look for the stated free space and check that nothing spills outside the frame.',
			[
				{
					label: 'Width wins / 140 × 68 max',
					file: 'logo.png',
					settings: { maxWidth: 140, maxHeight: 68 },
					frame: [140, 68],
					expect:
						'140 × 22.11 pt. The logo reaches the right inset and leaves blue below.',
				},
				{
					label: 'Height wins / 240 × 28 max',
					file: 'logo.png',
					settings: {
						width: 260,
						height: 'auto',
						maxWidth: 240,
						maxHeight: 28,
					},
					frame: [240, 28],
					expect:
						'177.33 × 28 pt. The 260 pt logo shrinks to the bottom inset and leaves blue at right.',
				},
				{
					label: 'Width only / 180 max',
					file: 'test.png',
					settings: { width: 'auto', height: 'auto', maxWidth: 180 },
					frame: [180, 180],
					expect:
						'180 × 180 pt. There is no height limit; the square itself determines the reference height.',
				},
				{
					label: 'No upscaling / 300 × 80 max',
					file: 'logo.png',
					settings: { width: 90, height: 30, maxWidth: 300, maxHeight: 80 },
					frame: [300, 80],
					expect:
						'90 × 30 pt. The explicit 3:1 shape stays small, with blue below and to the right.',
				},
			],
		);
	},
};
