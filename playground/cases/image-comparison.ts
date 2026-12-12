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
				label(sample.label, { fontSize: 16, marginTop: 4, marginBottom: 6 }),
				new Text(sample.expect, {
					fontSize: 12,
					width: width - 342,
					color: '#3d3954',
				}),
			],
			{ width: width - 342 },
		);
		renderer.addNode(
			new Row([notes, new Column([frame], { width: 322, paddingLeft: 6 })], {
				width,
				alignItems: 'flex-start',
				minHeight: 121,
				paddingTop: 13,
				paddingBottom: 13,
				borderTop: '1pt solid #d9dbe6',
			}),
		);
	}
}
