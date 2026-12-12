import path from 'node:path';
import type { PdfTestCase, PdfTestEngine } from './types.ts';

const CONTENT_WIDTH = 525;
const MAIN_WIDTH = 505;
const BLUE = '#5f97bf';
const LIGHT_BLUE = '#a9c7de';

function createSectionBar({ Text }: PdfTestEngine, text: string) {
	return new Text(text, {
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
	label: string,
	value: string,
	marginBottom = 9,
) {
	const field = new Column({
		width: MAIN_WIDTH,
		marginBottom,
	});

	field.addNode(
		new Text(label, {
			width: MAIN_WIDTH,
			fontSize: 9,
			fontWeight: 'bold',
			marginBottom: 2,
		}),
	);
	field.addNode(
		new Text(value, {
			width: MAIN_WIDTH,
			fontSize: 9,
			paddingLeft: 6,
			paddingRight: 6,
			paddingTop: 4,
			paddingBottom: 4,
			border: '1pt solid #8c8c8c',
		}),
	);
	return field;
}

function createTableRow(
	{ Row, Text }: PdfTestEngine,
	leftLabel: string,
	leftValue: string,
	rightLabel: string,
	rightValue: string,
	isHeader = false,
) {
	const labelBg = isHeader ? '#bfc6cc' : '#dddddd';
	const valueBg = isHeader ? '#bfc6cc' : '#efefef';
	const fontWeight = isHeader ? 'bold' : 'normal';
	const row = new Row({
		width: MAIN_WIDTH,
		justifyContent: 'flex-start',
		alignItems: 'stretch',
	});

	row
		.addNode(
			new Text(leftLabel, {
				width: 120,
				fontSize: 8,
				fontWeight,
				paddingLeft: 4,
				paddingRight: 4,
				paddingTop: 4,
				paddingBottom: 4,
				border: '1pt solid #9b9b9b',
				backgroundColor: labelBg,
			}),
		)
		.addNode(
			new Text(leftValue, {
				width: 132,
				fontSize: 8,
				fontWeight,
				paddingLeft: 4,
				paddingRight: 4,
				paddingTop: 4,
				paddingBottom: 4,
				border: '1pt solid #9b9b9b',
				backgroundColor: valueBg,
			}),
		)
		.addNode(
			new Text(rightLabel, {
				width: 120,
				fontSize: 8,
				fontWeight,
				paddingLeft: 4,
				paddingRight: 4,
				paddingTop: 4,
				paddingBottom: 4,
				border: '1pt solid #9b9b9b',
				backgroundColor: labelBg,
			}),
		)
		.addNode(
			new Text(rightValue, {
				width: 133,
				fontSize: 8,
				fontWeight,
				paddingLeft: 4,
				paddingRight: 4,
				paddingTop: 4,
				paddingBottom: 4,
				border: '1pt solid #9b9b9b',
				backgroundColor: valueBg,
			}),
		);

	return row;
}

export const paginatedReportCase: PdfTestCase = {
	name: 'paginated-report',
	description:
		'Two-page sample report with repeating headers and footers, a forced break, paired images, and a wrapping row.',
	build(engine, renderer, context) {
		const { Column, Image, Node, Row, Text } = engine;
		const renderedAt = context?.nowIso ?? new Date().toISOString();
		const showPageNumbers = true;

		const headerRow = new Row({
			width: CONTENT_WIDTH,
			justifyContent: 'space-between',
			alignItems: 'flex-start',
		});

		headerRow
			.addNode(
				new Node({
					width: 330,
					minHeight: '36mm',
				}),
			)
			.addNode(
				new Column({
					width: 175,
					paddingLeft: 6,
					paddingRight: 6,
					paddingTop: 6,
					paddingBottom: 6,
					border: '1pt solid #b0b0b0',
					backgroundColor: '#f5f5f5',
				})
					.addNode(
						new Text('LOGO PLACEHOLDER', {
							width: 161,
							fontSize: 11,
							fontWeight: 'bold',
							textAlign: 'center',
						}),
					)
					.addNode(
						new Text('MUSTERBERICHT', {
							width: 161,
							fontSize: 8,
							textAlign: 'center',
						}),
					),
			);

		const firstPage = new Column({
			width: MAIN_WIDTH + 24,
			paddingLeft: 12,
			paddingRight: 12,
			paddingTop: 12,
			paddingBottom: 0,
		});

		firstPage.addNode(
			new Text('Musterbericht: Medieninventar', {
				width: MAIN_WIDTH,
				fontSize: 20,
				fontWeight: 'bold',
				marginBottom: 6,
			}),
		);
		firstPage.addNode(
			new Text(
				'Soll: Die blaue Karte steht auf Seite 1. Die Inventarliste beginnt erst auf Seite 2. Kopfmarke und Seitennummer erscheinen auf beiden Seiten.',
				{
					width: MAIN_WIDTH,
					fontSize: 10,
					marginBottom: 12,
				},
			),
		);

		const summaryPanel = new Column({
			width: MAIN_WIDTH,
			paddingLeft: 10,
			paddingRight: 10,
			paddingTop: 8,
			paddingBottom: 8,
			marginBottom: 16,
			backgroundColor: BLUE,
		});

		summaryPanel
			.addNode(
				new Text('SAMMLUNG: Medienarchiv', {
					width: 485,
					fontSize: 8,
					fontWeight: 'bold',
					color: '#ffffff',
					marginBottom: 2,
				}),
			)
			.addNode(
				new Text('INHALT: Bilder, Grafiken und Dokumente', {
					width: 485,
					fontSize: 8,
					color: '#ffffff',
					marginBottom: 2,
				}),
			)
			.addNode(
				new Text('FORMAT: Digital und gedruckt', {
					width: 485,
					fontSize: 8,
					color: '#ffffff',
					marginBottom: 2,
				}),
			)
			.addNode(
				new Text('UMFANG: 240 Einträge', {
					width: 485,
					fontSize: 8,
					color: '#ffffff',
					marginBottom: 2,
				}),
			)
			.addNode(
				new Text('BEARBEITUNG: Redaktion', {
					width: 485,
					fontSize: 8,
					fontWeight: 'bold',
					color: '#ffffff',
					marginBottom: 2,
				}),
			)
			.addNode(
				new Text(`ERSTELLUNGSDATUM: ${renderedAt}`, {
					width: 485,
					fontSize: 8,
					color: '#ffffff',
				}),
			);

		firstPage.addNode(summaryPanel);
		firstPage.addNode(
			new Text('Prüfliste', {
				width: MAIN_WIDTH,
				fontSize: 10,
				fontWeight: 'bold',
				marginBottom: 8,
			}),
		);
		firstPage.addNode(
			new Text(
				[
					'- Bildformate und Auflösung der Vorschauen prüfen.',
					'- Fehlende Einträge und doppelte Dateinamen in der Sammlung erfassen.',
					'- Die Anzahl der Dateien mit der Inventarliste abgleichen.',
				].join('\n'),
				{
					width: MAIN_WIDTH,
					fontSize: 9,
					marginBottom: 20,
				},
			),
		);
		firstPage.addNode(
			new Text('ENDE SEITE 1 | Umbruch trotz freier Fläche', {
				width: MAIN_WIDTH,
				fontSize: 9,
				fontWeight: 'bold',
				paddingTop: 5,
				paddingBottom: 5,
				paddingLeft: 7,
				paddingRight: 7,
				border: '1pt solid #5f97bf',
			}),
		);

		const secondPage = new Column({
			width: MAIN_WIDTH + 24,
			paddingLeft: 12,
			paddingRight: 12,
			paddingTop: 8,
			paddingBottom: 0,
		});

		secondPage.addNode(createSectionBar(engine, 'SEITE 2 | INVENTARLISTE'));
		secondPage.addNode(
			new Text(
				'Soll: Die Bildrahmen sind gleich hoch, die Bildunterschriften bleiben darunter. In der Tabellenzeile „Skizzen“ wächst das Raster mit dem mehrzeiligen Feld.',
				{
					width: MAIN_WIDTH,
					fontSize: 10,
					marginBottom: 10,
				},
			),
		);
		secondPage.addNode(createLabeledField(engine, 'Sammlung:', 'Medienarchiv'));
		secondPage.addNode(
			createLabeledField(
				engine,
				'Ablage:',
				'Digitale Sammlung; sortiert nach Dateiformat.',
			),
		);

		const imageRow = new Row({
			width: MAIN_WIDTH,
			justifyContent: 'space-between',
			alignItems: 'stretch',
			marginBottom: 4,
		});

		const leftImage = new Column({
			width: 248,
			paddingLeft: 6,
			paddingRight: 6,
			paddingTop: 6,
			paddingBottom: 6,
			minHeight: 92,
			border: '1pt solid #8f8f8f',
			backgroundColor: '#e6eef5',
		});
		leftImage
			.addNode(
				new Text('Quadratische Vorschau', {
					width: 234,
					fontSize: 12,
					fontWeight: 'bold',
					textAlign: 'center',
					marginBottom: 3,
				}),
			)
			.addNode(
				new Image(path.resolve('images/test.png'), {
					width: 62,
					height: 'auto',
				}),
			);

		const rightImage = new Column({
			width: 248,
			paddingLeft: 6,
			paddingRight: 6,
			paddingTop: 6,
			paddingBottom: 6,
			minHeight: 92,
			border: '1pt solid #8f8f8f',
			backgroundColor: '#e6eef5',
		});
		rightImage
			.addNode(
				new Text('Breite Vorschau', {
					width: 234,
					fontSize: 12,
					fontWeight: 'bold',
					textAlign: 'center',
					marginBottom: 3,
				}),
			)
			.addNode(
				new Image(path.resolve('images/logo.png'), {
					width: 166,
					height: 'auto',
				}),
			);

		imageRow.addNode(leftImage).addNode(rightImage);
		secondPage.addNode(imageRow);

		const imageCaptionRow = new Row({
			width: MAIN_WIDTH,
			justifyContent: 'space-between',
			alignItems: 'flex-start',
			marginBottom: 10,
		});
		imageCaptionRow
			.addNode(
				new Text('Abb. 1: Quadrat (Beispielbild)', {
					width: 248,
					fontSize: 7,
				}),
			)
			.addNode(
				new Text('Abb. 2: Logo (Querformat)', {
					width: 248,
					fontSize: 7,
					textAlign: 'right',
				}),
			);
		secondPage.addNode(imageCaptionRow);

		secondPage.addNode(
			createLabeledField(
				engine,
				'Beschreibung der Sammlung:',
				'Die Sammlung enthält Originale und verkleinerte Vorschauen. Die Vorschauen werden für den Katalog nach Dateiformat sortiert und mit Bildunterschriften ergänzt.',
			),
		);
		secondPage.addNode(
			new Text('Sammlungsdaten:', {
				width: MAIN_WIDTH,
				fontSize: 9,
				fontWeight: 'bold',
				marginBottom: 2,
			}),
		);

		secondPage.addNode(
			createTableRow(
				engine,
				'Dateien insgesamt',
				'240',
				'Katalog vorhanden',
				'ja/nein',
			),
		);
		secondPage.addNode(
			createTableRow(
				engine,
				'Fotografien',
				'120',
				'Vorschauen erstellt',
				'120',
			),
		);
		secondPage.addNode(
			createTableRow(
				engine,
				'Illustrationen',
				'45',
				'Vektordateien',
				'ja/nein',
			),
		);
		secondPage.addNode(
			createTableRow(engine, 'Dokumente', '30', 'Text durchsuchbar', 'ja/nein'),
		);
		secondPage.addNode(
			createTableRow(
				engine,
				'Skizzen',
				'20',
				'Notiz zur Ablage',
				'Nur die fertigen Skizzen sind im Katalog sichtbar; Entwürfe bleiben in der Ablage.',
			),
		);
		secondPage.addNode(
			createTableRow(
				engine,
				'Vorlagen',
				'15',
				'Bearbeitbare Dateien',
				'ja/nein',
			),
		);
		secondPage.addNode(
			createTableRow(engine, 'Anhänge', '10', 'Sicherung vorhanden', 'ja/nein'),
		);
		secondPage.addNode(
			createTableRow(engine, 'Inventar geprüft', 'ja / nein', '', '', true),
		);

		renderer.addNode(firstPage);
		renderer.addNode(new engine.PageBreak());
		renderer.addNode(secondPage);

		renderer.setHeader(headerRow, { marginBottom: 8 });
		renderer.setFooter(
			({ pageNumber, totalPages }) => {
				const footer = new Row({
					width: CONTENT_WIDTH,
					justifyContent: 'space-between',
					alignItems: 'flex-start',
				});
				footer
					.addNode(
						new Text('MUSTERBERICHT', {
							width: 210,
							fontSize: 7,
							color: '#7f7f7f',
						}),
					)
					.addNode(
						new Text(
							showPageNumbers
								? `Medieninventar | Seite ${pageNumber} von ${totalPages}`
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
