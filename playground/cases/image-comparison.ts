import { Column, Image, type ImageSettings, Row, Text } from '../../index.ts';
import { exampleImage } from './example-image.ts';
import { label, masthead, paperlab } from './paperlab.ts';
import type { Renderer } from './types.ts';

type ImageSample = {
	label: string;
	file: 'logo.png' | 'fold.png';
	settings: ImageSettings;
	frame: [width: number, height: number];
	expect: string;
};

export function addImageComparisons(
	renderer: Renderer,
	title: string,
	guide: string,
	accent: `#${string}`,
	tint: string,
	mark: string,
	samples: ImageSample[],
) {
	const width = paperlab(
		renderer,
		'IMAGE LAB     /     DIMENSIONS IN PT',
		accent,
	);
	renderer.addNode(masthead(width, title, guide, accent, tint, mark));
	for (const [index, sample] of samples.entries()) {
		const [w, h] = sample.frame;
		// The reference bounds are independent of the measured image. Each edge adds 2 pt inset and 1 pt border.
		const frame = new Column(
			[new Image(exampleImage(sample.file), sample.settings)],
			{
				width: w + 6,
				height: h + 6,
				padding: 2,
				border: `1pt solid ${accent}`,
				backgroundColor: tint,
			},
		);
		const notes = new Column(
			[
				label(
					`0${index + 1}    /    ${sample.file === 'logo.png' ? 'WORDMARK' : 'ART PRINT'}`,
					{ color: accent },
				),
				label(sample.label, { fontSize: 15, marginTop: 2, marginBottom: 3 }),
				new Text(sample.expect, {
					fontSize: 11,
					color: '#3d3954',
				}),
			],
			{ flex: 1, alignItems: 'stretch' },
		);
		renderer.addNode(
			new Row([notes, new Column([frame], { width: 322, paddingLeft: 6 })], {
				width,
				gap: 20,
				alignItems: 'flex-start',
				minHeight: 92,
				paddingTop: 5,
				paddingBottom: 5,
				borderTop: '1pt solid #d9dbe6',
			}),
		);
	}
	const fits = [
		['fill', 'center'],
		['contain', 'right'],
		['cover', '50% 35%'],
		['none', 'center'],
		['scale-down', 'left'],
	] as const;
	renderer.addNode(
		new Row(
			fits.map(
				([objectFit, objectPosition]) =>
					new Column(
						[
							label(objectFit, { color: accent, marginBottom: 4 }),
							new Image(exampleImage('fold.png'), {
								height: 36,
								objectFit,
								objectPosition,
								backgroundColor: tint,
							}),
						],
						{ flex: 1, alignItems: 'stretch' },
					),
			),
			{ width, gap: 8, paddingTop: 8, borderTop: `1pt solid ${accent}` },
		),
	);
}
