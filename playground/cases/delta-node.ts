import path from 'node:path';
import type { PdfTestCase } from './types.ts';

const CONTENT_WIDTH = 525;

const logoPath = path.resolve(process.cwd(), 'images', 'logo.png');
const testImagePath = path.resolve(process.cwd(), 'images', 'test.png');

export const deltaNodeCase: PdfTestCase = {
	name: 'delta-node',
	description:
		'Quill Delta rendering coverage for styles, font sizes, lists, links, and images.',
	build({ Column, Delta, Text }, renderer) {
		const content = new Column(renderer, {
			width: CONTENT_WIDTH,
			paddingLeft: 12,
			paddingRight: 12,
			paddingTop: 12,
			paddingBottom: 12,
			backgroundColor: '#fafafa',
			borderWidth: 1,
			borderColor: '#d8d8d8',
		});

		content.addNode(
			new Text(renderer, 'Quill Delta: styles, lists and embeds', {
				width: 501,
				fontSize: 16,
				fontWeight: 'bold',
				marginBottom: 10,
			}),
		);

		content.addNode(
			new Text(
				renderer,
				[
					'1. Styles: marked words share a baseline; underlines should not touch the next line.',
					'2. Lists: continuation lines align with item text; nested markers are inset.',
					'3. Embeds: the linked logo comes first, then the square image, then the end marker.',
				].join('\n'),
				{
					width: 501,
					fontSize: 10,
					marginBottom: 8,
				},
			),
		);

		content.addNode(
			new Delta(
				renderer,
				{
					ops: [
						{
							insert: '1. Inline styles and sizes\n',
							attributes: { size: 22, bold: true },
						},
						{ insert: 'This line contains ' },
						{ insert: 'bold', attributes: { bold: true } },
						{ insert: ', ' },
						{ insert: 'cursive', attributes: { cursive: true } },
						{ insert: ', ' },
						{ insert: 'underlined', attributes: { underline: true } },
						{ insert: ', and a ' },
						{
							insert: 'clickable link',
							attributes: {
								link: 'https://quilljs.com',
								underline: true,
							},
						},
						{ insert: '.\n' },
						{ insert: 'Different font sizes: ' },
						{ insert: 'small ', attributes: { size: 'small' } },
						{
							insert: 'small bold ',
							attributes: { size: 'small', bold: true },
						},
						{
							insert: 'small italic ',
							attributes: { size: 'small', italic: true },
						},
						{ insert: 'normal ', attributes: { size: 12 } },
						{ insert: 'large ', attributes: { size: 'large' } },
						{ insert: '18px ', attributes: { size: '18px' } },
						{ insert: 'huge', attributes: { size: 'huge', bold: true } },
						{ insert: '\n' },
						{
							insert: '2. Numbering, wrap and nesting\n',
							attributes: { bold: true },
						},
						{ insert: 'Ordered list item one' },
						{ insert: '\n', attributes: { list: 'ordered' } },
						{
							insert:
								'Ordered item two is intentionally longer than the available line. The next line still belongs to item two and should start under its first word, with no marker of its own.',
						},
						{ insert: '\n', attributes: { list: 'ordered' } },
						{ insert: 'Ordered nested item level 1' },
						{ insert: '\n', attributes: { list: 'ordered', indent: 1 } },
						{ insert: 'Unordered list item one' },
						{ insert: '\n', attributes: { list: 'bullet' } },
						{ insert: 'Unordered nested item with ' },
						{
							insert: 'linked text',
							attributes: { link: 'https://example.com/docs', bold: true },
						},
						{ insert: '\n', attributes: { list: 'bullet', indent: 1 } },
						{ insert: 'Bullet item with ' },
						{ insert: 'small bold', attributes: { size: 'small', bold: true } },
						{ insert: ' text inside the list' },
						{ insert: '\n', attributes: { list: 'bullet' } },
						{
							insert: '3. Image embeds (logo links to example.com/logo)\n',
							attributes: { bold: true },
						},
						{
							insert: { image: logoPath },
							attributes: { width: 220, link: 'https://example.com/logo' },
						},
						{ insert: '\n' },
						{
							insert: { image: testImagePath },
							attributes: { width: 260, height: 'auto' },
						},
						{ insert: '\n' },
						{ insert: 'END OF DELTA', attributes: { bold: true } },
					],
				},
				{
					width: 501,
					paddingLeft: 8,
					paddingRight: 8,
					paddingTop: 8,
					paddingBottom: 8,
					borderWidth: 1,
					borderColor: '#a9a9a9',
					backgroundColor: '#ffffff',
					marginBottom: 0,
				},
			),
		);

		renderer.addNode(content);
	},
};
