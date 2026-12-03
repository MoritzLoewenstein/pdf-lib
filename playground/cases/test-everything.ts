import { fileURLToPath } from 'node:url';
import type { PdfTestCase } from './types.ts';

const width = 525;
const ink = '#102a43';
const muted = '#486581';
const accent = '#096b72';
const pale = '#e5f5f3';
const border = { width: 1, color: '#bcccdc' };
const logo = fileURLToPath(new URL('../../images/logo.png', import.meta.url));

export const testEverythingCase: PdfTestCase = {
	name: 'test-everything',
	description:
		'Two-page climate brief with typography, rotated wrapping, images, tables, links, lists, and page decorations.',
	build({ Column, Delta, Image, Row, Text }, renderer) {
		const text = (
			content: string,
			settings?: ConstructorParameters<typeof Text>[2],
		) =>
			new Text(renderer, content, {
				width,
				fontSize: 12,
				fontColor: ink,
				...settings,
			});
		const section = (title: string) =>
			text(title, {
				headingLevel: 2,
				fontSize: 18,
				marginTop: 18,
				marginBottom: 8,
			});

		renderer.setHeader(
			text('PDF-LIB PLAYGROUND  /  VISUAL CHECK', {
				fontSize: 10,
				fontWeight: 'bold',
				fontColor: '#ffffff',
				backgroundColor: ink,
				paddingLeft: 12,
				paddingRight: 12,
				paddingTop: 8,
				paddingBottom: 8,
			}),
			{ marginBottom: 16 },
		);
		renderer.setFooter(
			({ pageNumber, totalPages }) =>
				new Row(renderer, { width, fillHeight: false })
					.addNode(
						text('CLIMATE BRIEF  /  SAMPLE DATA', {
							width: 340,
							fontSize: 10,
							fontColor: muted,
						}),
					)
					.addNode(
						text(`Page ${pageNumber} of ${totalPages}`, {
							width: 145,
							fontSize: 10,
							fontColor: muted,
							textAlign: 'right',
						}),
					),
			{ marginTop: 10 },
		);

		const overview = new Column(renderer, { width, breakPageAfter: true });
		overview.addNode(
			text('Climate readiness brief', {
				headingLevel: 1,
				fontSize: 32,
				marginTop: 0,
				marginBottom: 6,
			}),
		);
		overview.addNode(
			text('01  /  OVERVIEW     •     München, 2030 scenario', {
				fontColor: accent,
				fontWeight: 'bold',
				marginBottom: 16,
			}),
		);
		overview.addNode(
			text(
				'Use this page to compare nested boxes, numeric alignment, image fitting and bottom-to-top wrapping between engines.',
				{ marginBottom: 8 },
			),
		);

		const kpis = new Row(renderer, { width, columnGap: 12 });
		for (const [value, label] of [
			['+2.4 °C', 'Temperature rise'],
			['180 m²', 'Shaded area'],
			['€ 24,000', 'Pilot budget'],
		]) {
			const card = new Column(renderer, {
				width: 167,
				paddingLeft: 10,
				paddingRight: 10,
				paddingTop: 10,
				paddingBottom: 10,
				backgroundColor: pale,
				border: { width: 2, color: accent },
				borderSides: ['top'],
			});
			card.addNode(
				text(value, {
					width: 147,
					fontSize: 22,
					fontWeight: 'bold',
					textAlign: 'right',
				}),
			);
			card.addNode(
				text(label, {
					width: 147,
					fontSize: 11,
					fontColor: muted,
					textAlign: 'right',
				}),
			);
			kpis.addNode(card);
		}
		overview.addNode(kpis);

		overview.addNode(section('Risk panel'));
		overview.addNode(
			text(
				'The teal label should read upward on two centered lines. The logo should retain its aspect ratio.',
				{ marginBottom: 8 },
			),
		);
		const panel = new Row(renderer, {
			width,
			columnGap: 12,
			fillHeight: false,
		});
		panel.addNode(
			text('PHYSICAL CLIMATE RISKS', {
				width: 62,
				fixedHeight: renderer.toPDFUnit(109),
				paddingLeft: 8,
				paddingRight: 8,
				paddingTop: 6,
				paddingBottom: 13,
				fontSize: 11,
				fontWeight: 'bold',
				fontColor: '#ffffff',
				textAlign: 'center',
				textOrientation: 'bottom-to-top',
				backgroundColor: accent,
			}),
		);
		panel.addNode(
			new Column(renderer, {
				width: 451,
				paddingLeft: 12,
				paddingRight: 12,
				paddingTop: 10,
				paddingBottom: 10,
				border,
			})
				.addNode(
					text('Heat and heavy rain', {
						width: 427,
						fontWeight: 'bold',
						marginBottom: 4,
					}),
				)
				.addNode(
					text(
						'Shade the south courtyard before summer. Protect ground-floor equipment and verify the path of runoff.',
						{ width: 427, marginBottom: 8 },
					),
				)
				.addNode(
					new Image(renderer, logo, {
						width: 'auto',
						height: 'auto',
						maxWidth: 160,
						maxHeight: 23,
					}),
				),
		);
		overview.addNode(panel);

		overview.addNode(section('Decision notes'));
		overview.addNode(
			new Delta(
				renderer,
				[
					{ insert: 'Approve a staged pilot. ', attributes: { bold: true } },
					{
						insert: 'Recheck after the first summer.\n',
						attributes: { italic: true },
					},
					{ insert: 'Map shade at 14:00.\n', attributes: { list: 'ordered' } },
					{
						insert: 'Include the south entrance.\n',
						attributes: { list: 'bullet', indent: 1 },
					},
					{
						insert: 'Survey the loading bay.\n',
						attributes: { list: 'ordered' },
					},
					{ insert: 'Reference: ' },
					{
						insert: 'open the sample report',
						attributes: { link: 'https://example.com/report', underline: true },
					},
					{ insert: '.\n' },
				],
				{
					width,
					fontSize: 12,
					paddingLeft: 12,
					paddingRight: 12,
					paddingTop: 8,
					paddingBottom: 8,
					border,
				},
			),
		);
		renderer.addNode(overview);

		const detail = new Column(renderer, { breakInside: 'auto', width });
		detail.addNode(
			text('Measures and follow-up', {
				headingLevel: 1,
				fontSize: 29,
				marginTop: 0,
				marginBottom: 6,
			}),
		);
		detail.addNode(
			text('02  /  ACTION REGISTER', {
				fontColor: accent,
				fontWeight: 'bold',
				marginBottom: 12,
			}),
		);
		detail.addNode(
			text(
				'The multiline action in the middle should stretch its entire row. Costs should line up at the right edge.',
				{ marginBottom: 10 },
			),
		);
		const row = (cells: string[], backgroundColor: string, heading = false) => {
			const result = new Row(renderer, { width });
			const widths = [245, 160, 120];
			for (const [i, cell] of cells.entries()) {
				result.addNode(
					text(cell, {
						width: widths[i],
						paddingLeft: 10,
						paddingRight: 10,
						paddingTop: 8,
						paddingBottom: 8,
						textAlign: i === 2 ? 'right' : 'left',
						verticalAlign: 'middle',
						fontColor: heading ? '#ffffff' : ink,
						fontWeight: heading ? 'bold' : 'normal',
						backgroundColor,
						border,
						borderSides: ['bottom'],
					}),
				);
			}
			return result;
		};
		detail.addNode(row(['Action', 'Owner', 'Budget'], ink, true));
		detail.addNode(
			row(['Install removable sun shades', 'Facilities', '€ 12,500'], pale),
		);
		detail.addNode(
			row(
				[
					'Survey drainage at the loading bay and record which paths are blocked during intense rainfall',
					'Site operations',
					'€ 3,000',
				],
				'#ffffff',
			),
		);
		detail.addNode(
			row(['Move backup power controls', 'Engineering', '€ 8,500'], pale),
		);

		detail.addNode(section('Reading-width check'));
		const comparison = new Row(renderer, {
			width,
			columnGap: 15,
			fillHeight: false,
		});
		const paragraph =
			'The field team will measure afternoon temperatures in the courtyard and at the loading bay. Record both shaded and exposed points so the next inspection can compare results directly.';
		for (const [caption, textAlign] of [
			['Ragged right', 'left'],
			['Justified', 'justify'],
		] as const) {
			comparison.addNode(
				new Column(renderer, {
					width: 255,
					paddingLeft: 10,
					paddingRight: 10,
					paddingTop: 8,
					paddingBottom: 8,
					border,
				})
					.addNode(
						text(caption, { width: 235, fontWeight: 'bold', marginBottom: 6 }),
					)
					.addNode(text(paragraph, { width: 235, textAlign })),
			);
		}
		detail.addNode(comparison);
		detail.addNode(section('Acceptance criteria'));
		detail.addNode(
			new Text(
				renderer,
				'01  Verify the shaded area at the south entrance.\n02  Photograph the drainage route after the next storm.\n03  Confirm that the second page footer shows the correct total.',
				{
					width,
					fontSize: 12,
					fontColor: ink,
					paddingLeft: 12,
					paddingRight: 12,
					paddingTop: 8,
					paddingBottom: 8,
					backgroundColor: pale,
				},
			),
		);
		renderer.addNode(detail);
	},
};
