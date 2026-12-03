import path from 'node:path';
import type { PdfTestCase, PdfTestEngine, Renderer } from './types.ts';

const CONTENT_WIDTH = 525;
const MAIN_WIDTH = 505;
const BLUE = '#5f97bf';
const LIGHT_BLUE = '#a9c7de';

function createSectionBar(
	{ Text }: PdfTestEngine,
	renderer: Renderer,
	text: string,
) {
	return new Text(renderer, text, {
		width: MAIN_WIDTH,
		paddingLeft: 8,
		paddingRight: 8,
		paddingTop: 5,
		paddingBottom: 5,
		backgroundColor: LIGHT_BLUE,
		color: '#ffffff',
		fontWeight: 'bold',
		fontSize: 9,
		marginBottom: 10,
	});
}

function createLabeledField(
	{ Column, Text }: PdfTestEngine,
	renderer: Renderer,
	label: string,
	value: string,
	marginBottom = 9,
) {
	const field = new Column(renderer, {
		width: MAIN_WIDTH,
		marginBottom,
		fillHeight: false,
	});

	field.addNode(
		new Text(renderer, label, {
			width: MAIN_WIDTH,
			fontSize: 9,
			fontWeight: 'bold',
			marginBottom: 2,
		}),
	);
	field.addNode(
		new Text(renderer, value, {
			width: MAIN_WIDTH,
			fontSize: 9,
			paddingLeft: 6,
			paddingRight: 6,
			paddingTop: 4,
			paddingBottom: 4,
			borderWidth: 1,
			borderColor: '#8c8c8c',
		}),
	);
	return field;
}

function createTableRow(
	{ Row, Text }: PdfTestEngine,
	renderer: Renderer,
	leftLabel: string,
	leftValue: string,
	rightLabel: string,
	rightValue: string,
	isHeader = false,
) {
	const labelBg = isHeader ? '#bfc6cc' : '#dddddd';
	const valueBg = isHeader ? '#bfc6cc' : '#efefef';
	const fontWeight = isHeader ? 'bold' : 'normal';
	const row = new Row(renderer, {
		width: MAIN_WIDTH,
		justifyContent: 'flex-start',
		fillHeight: true,
	});

	row
		.addNode(
			new Text(renderer, leftLabel, {
				width: 120,
				fontSize: 8,
				fontWeight,
				paddingLeft: 4,
				paddingRight: 4,
				paddingTop: 4,
				paddingBottom: 4,
				borderWidth: 1,
				borderColor: '#9b9b9b',
				backgroundColor: labelBg,
			}),
		)
		.addNode(
			new Text(renderer, leftValue, {
				width: 132,
				fontSize: 8,
				fontWeight,
				paddingLeft: 4,
				paddingRight: 4,
				paddingTop: 4,
				paddingBottom: 4,
				borderWidth: 1,
				borderColor: '#9b9b9b',
				backgroundColor: valueBg,
			}),
		)
		.addNode(
			new Text(renderer, rightLabel, {
				width: 120,
				fontSize: 8,
				fontWeight,
				paddingLeft: 4,
				paddingRight: 4,
				paddingTop: 4,
				paddingBottom: 4,
				borderWidth: 1,
				borderColor: '#9b9b9b',
				backgroundColor: labelBg,
			}),
		)
		.addNode(
			new Text(renderer, rightValue, {
				width: 133,
				fontSize: 8,
				fontWeight,
				paddingLeft: 4,
				paddingRight: 4,
				paddingTop: 4,
				paddingBottom: 4,
				borderWidth: 1,
				borderColor: '#9b9b9b',
				backgroundColor: valueBg,
			}),
		);

	return row;
}

export const riskProfileCase: PdfTestCase = {
	name: 'risk-profile',
	description:
		'Two-page risk profile with a forced break, paired images, and a wrapping table row.',
	build(engine, renderer, context) {
		const { Column, Image, Node, Row, Text } = engine;
		const renderedAt = context?.nowIso ?? new Date().toISOString();
		const showPageNumbers = true;

		const headerRow = new Row(renderer, {
			width: CONTENT_WIDTH,
			justifyContent: 'space-between',
			fillHeight: false,
		});

		headerRow
			.addNode(
				new Node(renderer, {
					width: 330,
					minHeight: 36,
				}),
			)
			.addNode(
				new Column(renderer, {
					width: 175,
					paddingLeft: 6,
					paddingRight: 6,
					paddingTop: 6,
					paddingBottom: 6,
					borderWidth: 1,
					borderColor: '#b0b0b0',
					backgroundColor: '#f5f5f5',
				})
					.addNode(
						new Text(renderer, 'LOGO PLACEHOLDER', {
							width: 163,
							fontSize: 11,
							fontWeight: 'bold',
							textAlign: 'center',
						}),
					)
					.addNode(
						new Text(renderer, 'KUMA PRO FIT', {
							width: 163,
							fontSize: 8,
							textAlign: 'center',
						}),
					),
			);

		const firstPage = new Column(renderer, {
			width: MAIN_WIDTH + 24,
			paddingLeft: 12,
			paddingRight: 12,
			paddingTop: 12,
			paddingBottom: 0,
		});

		firstPage.addNode(
			new Text(renderer, 'Risikoprofil: Standort Nord', {
				width: MAIN_WIDTH,
				fontSize: 20,
				fontWeight: 'bold',
				marginBottom: 6,
			}),
		);
		firstPage.addNode(
			new Text(
				renderer,
				'Soll: Die blaue Karte steht auf Seite 1. Das Standortformular beginnt erst auf Seite 2. Kopfmarke und Seitennummer erscheinen auf beiden Seiten.',
				{
					width: MAIN_WIDTH,
					fontSize: 10,
					marginBottom: 12,
				},
			),
		);

		const profilePanel = new Column(renderer, {
			width: MAIN_WIDTH,
			paddingLeft: 10,
			paddingRight: 10,
			paddingTop: 8,
			paddingBottom: 8,
			marginBottom: 16,
			backgroundColor: BLUE,
		});

		profilePanel
			.addNode(
				new Text(renderer, 'UNTERNEHMEN: Musterbetrieb GmbH', {
					width: 485,
					fontSize: 8,
					fontWeight: 'bold',
					color: '#ffffff',
					marginBottom: 2,
				}),
			)
			.addNode(
				new Text(renderer, 'UNTERNEHMENSFUNKTION: Fertigung und Logistik', {
					width: 485,
					fontSize: 8,
					color: '#ffffff',
					marginBottom: 2,
				}),
			)
			.addNode(
				new Text(renderer, 'UNTERNEHMENSBRANCHE: Maschinenbau', {
					width: 485,
					fontSize: 8,
					color: '#ffffff',
					marginBottom: 2,
				}),
			)
			.addNode(
				new Text(renderer, 'UNTERNEHMENSGRÖSSE: 240 Beschäftigte', {
					width: 485,
					fontSize: 8,
					color: '#ffffff',
					marginBottom: 2,
				}),
			)
			.addNode(
				new Text(renderer, 'KLIMA PRO FIT INITIATIVE: Vorname Nachname', {
					width: 485,
					fontSize: 8,
					fontWeight: 'bold',
					color: '#ffffff',
					marginBottom: 2,
				}),
			)
			.addNode(
				new Text(renderer, `ERSTELLUNGSDATUM: ${renderedAt}`, {
					width: 485,
					fontSize: 8,
					color: '#ffffff',
				}),
			);

		firstPage.addNode(profilePanel);
		firstPage.addNode(
			new Text(renderer, 'Prüfauftrag', {
				width: MAIN_WIDTH,
				fontSize: 10,
				fontWeight: 'bold',
				marginBottom: 8,
			}),
		);
		firstPage.addNode(
			new Text(
				renderer,
				[
					'- Senke an der Nordrampe auf Starkregenrisiko prüfen.',
					'- Hitzestau an der Südseite und Verschattung am Pausenbereich erfassen.',
					'- Gebäudeflächen und vorhandene Schutzmaßnahmen im Formular abgleichen.',
				].join('\n'),
				{
					width: MAIN_WIDTH,
					fontSize: 9,
					marginBottom: 20,
				},
			),
		);
		firstPage.addNode(
			new Text(renderer, 'ENDE SEITE 1 | Umbruch trotz freier Fläche', {
				width: MAIN_WIDTH,
				fontSize: 9,
				fontWeight: 'bold',
				paddingTop: 5,
				paddingBottom: 5,
				paddingLeft: 7,
				paddingRight: 7,
				borderWidth: 1,
				borderColor: '#5f97bf',
			}),
		);

		const secondPage = new Column(renderer, {
			width: MAIN_WIDTH + 24,
			paddingLeft: 12,
			paddingRight: 12,
			paddingTop: 8,
			paddingBottom: 0,
		});

		secondPage.addNode(
			createSectionBar(engine, renderer, 'SEITE 2 | STANDORTFORMULAR'),
		);
		secondPage.addNode(
			new Text(
				renderer,
				'Soll: Die Bildrahmen sind gleich hoch, die Bildunterschriften bleiben darunter. In der Tabellenzeile „davon Gewässer“ wächst das Raster mit dem mehrzeiligen Feld.',
				{
					width: MAIN_WIDTH,
					fontSize: 10,
					marginBottom: 10,
				},
			),
		);
		secondPage.addNode(
			createLabeledField(
				engine,
				renderer,
				'Unternehmen:',
				'Musterbetrieb GmbH',
			),
		);
		secondPage.addNode(
			createLabeledField(
				engine,
				renderer,
				'Lagebeschreibung:',
				'Gewerbegebiet am Fluss; Zufahrt über die Nordrampe.',
			),
		);

		const imageRow = new Row(renderer, {
			width: MAIN_WIDTH,
			justifyContent: 'space-between',
			fillHeight: true,
			marginBottom: 4,
		});

		const leftImage = new Column(renderer, {
			width: 248,
			paddingLeft: 6,
			paddingRight: 6,
			paddingTop: 6,
			paddingBottom: 6,
			minHeight: renderer.toPDFUnit(92),
			borderWidth: 1,
			borderColor: '#8f8f8f',
			backgroundColor: '#e6eef5',
		});
		leftImage
			.addNode(
				new Text(renderer, 'Nordrampe', {
					width: 236,
					fontSize: 12,
					fontWeight: 'bold',
					textAlign: 'center',
					marginBottom: 3,
				}),
			)
			.addNode(
				new Image(renderer, path.resolve('images/test.png'), {
					width: 62,
					height: 'auto',
				}),
			);

		const rightImage = new Column(renderer, {
			width: 248,
			paddingLeft: 6,
			paddingRight: 6,
			paddingTop: 6,
			paddingBottom: 6,
			minHeight: renderer.toPDFUnit(92),
			borderWidth: 1,
			borderColor: '#8f8f8f',
			backgroundColor: '#e6eef5',
		});
		rightImage
			.addNode(
				new Text(renderer, 'Projektkennung', {
					width: 236,
					fontSize: 12,
					fontWeight: 'bold',
					textAlign: 'center',
					marginBottom: 3,
				}),
			)
			.addNode(
				new Image(renderer, path.resolve('images/logo.png'), {
					width: 166,
					height: 'auto',
				}),
			);

		imageRow.addNode(leftImage).addNode(rightImage);
		secondPage.addNode(imageRow);

		const imageCaptionRow = new Row(renderer, {
			width: MAIN_WIDTH,
			justifyContent: 'space-between',
			fillHeight: false,
			marginBottom: 10,
		});
		imageCaptionRow
			.addNode(
				new Text(renderer, 'Abb. 1: Quadrat (Beispielbild)', {
					width: 248,
					fontSize: 7,
				}),
			)
			.addNode(
				new Text(renderer, 'Abb. 2: Logo (Querformat)', {
					width: 248,
					fontSize: 7,
					textAlign: 'right',
				}),
			);
		secondPage.addNode(imageCaptionRow);

		secondPage.addNode(
			createLabeledField(
				engine,
				renderer,
				'Allgemeine Standortbeschreibung:',
				'Die Halle liegt südlich des Flusses. Das Gelände fällt zur Nordrampe ab; bei Starkregen sammelt sich dort Wasser. Die Südseite ist unverschattet.',
			),
		);
		secondPage.addNode(
			new Text(renderer, 'Gebaeudedaten:', {
				width: MAIN_WIDTH,
				fontSize: 9,
				fontWeight: 'bold',
				marginBottom: 2,
			}),
		);

		secondPage.addNode(
			createTableRow(
				engine,
				renderer,
				'Gesamte Flaeche',
				'XX.XXX m2',
				'Fassadenbegruenung',
				'ja/nein',
			),
		);
		secondPage.addNode(
			createTableRow(
				engine,
				renderer,
				'davon ueberbaut',
				'XX.XXX m2',
				'Begruente der Gebaeude',
				'XX.XXX m2',
			),
		);
		secondPage.addNode(
			createTableRow(
				engine,
				renderer,
				'davon versiegelt',
				'XX.XXX m2',
				'Solarenergieauf',
				'ja/nein',
			),
		);
		secondPage.addNode(
			createTableRow(
				engine,
				renderer,
				'davon begruent',
				'X.XXX m2',
				'Schwarzdaecher',
				'ja/nein',
			),
		);
		secondPage.addNode(
			createTableRow(
				engine,
				renderer,
				'davon Gewässer',
				'380 m²',
				'Verschattung',
				'Nur am Pausenbereich vorhanden; an der Südseite fehlt sie vollständig.',
			),
		);
		secondPage.addNode(
			createTableRow(
				engine,
				renderer,
				'Flaeche Flachdach',
				'XX.XXX m2',
				'Vertikale-/ anlage',
				'ja/nein',
			),
		);
		secondPage.addNode(
			createTableRow(
				engine,
				renderer,
				'davon nutzbar',
				'XXX m2',
				'PV-Anlage',
				'ja/nein',
			),
		);
		secondPage.addNode(
			createTableRow(
				engine,
				renderer,
				'Dachbegruenung',
				'ja / nein',
				'',
				'',
				true,
			),
		);

		renderer.addNode(firstPage);
		renderer.addNode(new engine.PageBreak(renderer));
		renderer.addNode(secondPage);

		renderer.setHeader(headerRow, { marginBottom: 8 });
		renderer.setFooter(
			({ pageNumber, totalPages }) => {
				const footer = new Row(renderer, {
					width: CONTENT_WIDTH,
					justifyContent: 'space-between',
					fillHeight: false,
				});
				footer
					.addNode(
						new Text(renderer, 'c. KUMA PRO FIT', {
							width: 210,
							fontSize: 7,
							color: '#7f7f7f',
						}),
					)
					.addNode(
						new Text(
							renderer,
							showPageNumbers
								? `Unternehmen 001 | Risikoprofil | Seite ${pageNumber} von ${totalPages}`
								: '',
							{
								width: 295,
								fontSize: 7,
								color: '#7f7f7f',
								textAlign: 'right',
							},
						),
					);
				return footer;
			},
			{ marginTop: 8 },
		);
	},
};
