import path from 'node:path';
import type { PdfTestEngine, Renderer } from './types.ts';

type ImageSample = {
	label: string;
	file: 'logo.png' | 'test.png';
	settings: NonNullable<ConstructorParameters<PdfTestEngine['Image']>[2]>;
	frame: [width: number, height: number];
	expect: string;
};

// The reference frame has independent dimensions, not the measured image size.
export function addImageComparisons<R extends Renderer>(
	{ Column, Image, Row, Text }: PdfTestEngine<R>,
	renderer: R,
	title: string,
	guide: string,
	samples: ImageSample[],
) {
	const width = 525;
	renderer.addNode(
		new Text(renderer, title, {
			width,
			fontSize: 20,
			fontWeight: 'bold',
			marginBottom: 5,
		}),
	);
	renderer.addNode(
		new Text(renderer, guide, {
			width,
			fontSize: 11,
			marginBottom: 14,
		}),
	);

	for (const [index, sample] of samples.entries()) {
		const [frameWidth, frameHeight] = sample.frame;
		// Each edge adds two units of padding and one unit of border.
		const frame = new Column(renderer, {
			width: frameWidth + 6,
			height: frameHeight + 6,
			minHeight: frameHeight + 6,
			paddingLeft: 2,
			paddingRight: 2,
			paddingTop: 2,
			paddingBottom: 2,
			border: '1pt solid #3d699e',
			backgroundColor: '#ddeafa',
		}).addNode(
			new Image(renderer, path.resolve('images', sample.file), sample.settings),
		);
		const notes = new Column(renderer, { width: 195 })
			.addNode(
				new Text(renderer, `${index + 1}. ${sample.label}`, {
					width: 195,
					fontSize: 11,
					fontWeight: 'bold',
					marginBottom: 4,
				}),
			)
			.addNode(new Text(renderer, sample.expect, { width: 195, fontSize: 10 }));
		renderer.addNode(
			new Row(renderer, {
				width,
				justifyContent: 'flex-start',
				columnGap: 12,
				alignItems: 'flex-start',
				marginBottom: 14,
			})
				.addNode(notes)
				.addNode(frame),
		);
	}
}
