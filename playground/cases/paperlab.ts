import {
	type ColorInput,
	Column,
	Page,
	Row,
	Text,
	type TextContent,
	type TextSettings,
} from '../../index.ts';
import type { Renderer } from './types.ts';

export function label(text: TextContent, settings: TextSettings = {}) {
	return new Text(text, {
		fontSize: 11,
		fontWeight: 'bold',
		color: '#201a36',
		...settings,
	});
}

export function paperlab(
	renderer: Renderer,
	section: string,
	accent: `#${string}`,
) {
	const width = Math.floor(renderer.contentWidth);
	renderer.setHeader(
		new Row(
			[
				label('PAPERLAB     /     PRINT STUDIES'),
				label(section, { color: accent }),
			],
			{ width, alignItems: 'start' },
		),
		{ marginBottom: 13 },
	);
	renderer.setFooter(
		new Row(
			[
				label('PAPERLAB     +     PDF-LIB', { color: accent }),
				label([Page.number(), '   /   ', Page.total()], {
					width: 80,
					textAlign: 'right',
				}),
			],
			{
				width,
				paddingTop: 8,
				borderTop: `1pt solid ${accent}`,
				alignItems: 'start',
			},
		),
		{ marginTop: 12 },
	);
	return width;
}

export function masthead(
	width: number,
	title: string,
	subtitle: string,
	color: ColorInput,
	paper: ColorInput,
	mark: string,
) {
	return new Row(
		[
			new Column(
				[
					label(title, { fontSize: 33, color: paper }),
					new Text(subtitle, {
						fontSize: 12,
						color: paper,
						marginTop: 5,
						paddingRight: 25,
					}),
				],
				{ flex: 1, alignItems: 'stretch', paddingLeft: 20, paddingTop: 13 },
			),
			label(mark, {
				width: 105,
				height: 105,
				fontSize: 44,
				textAlign: 'center',
				alignContent: 'center',
				color,
				backgroundColor: paper,
				borderTopLeftRadius: 53,
				borderBottomRightRadius: 53,
			}),
		],
		{
			width,
			backgroundColor: color,
			borderBottomRightRadius: 53,
			alignItems: 'start',
			marginBottom: 20,
		},
	);
}
