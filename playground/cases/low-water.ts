import {
	Column,
	Delta,
	Grid,
	GridCell,
	H1,
	H2,
	Image,
	ListItem,
	OrderedList,
	Page,
	PageBreak,
	Paragraph,
	Row,
	Table,
	TableCell,
	Text,
	type TextSettings,
} from '../../index.ts';
import { exampleImage } from './example-image.ts';
import type { PdfTestCase } from './types.ts';

const ink = '#102d3c';
const teal = '#145963';
const sea = '#a4dad0';
const sand = '#fff1d2';
const vermilion = '#ed5639';
const rust = '#ac351f';
const paper = '#fff9ec';
const number = (n: number) => String(n).padStart(2, '0');
const label = (text: string, settings: TextSettings = {}) =>
	new Text(text, {
		fontWeight: 'bold',
		fontSize: 10,
		color: ink,
		...settings,
	});
const art = (file: string, alt: string, maxWidth: number) =>
	new Image(exampleImage(`low-water/${file}.png`), {
		maxWidth,
		height: 'auto',
		width: 'auto',
		alt,
	});
const heading = (text: string) =>
	new H2(text, {
		fontSize: 37,
		color: ink,
		marginTop: 3,
		marginBottom: 9,
	});
const prose = {
	color: ink,
	textAlign: 'justify',
	fontSize: 12,
	lineHeight: 1.32,
} as const;

function cover(width: number) {
	return new Page([
		new Row(
			[
				new H1('LOW WATER', {
					fontSize: 80,
					color: ink,
					marginTop: 0,
					marginBottom: 0,
				}),
				label('01', {
					width: 70,
					height: 70,
					fontSize: 32,
					textAlign: 'center',
					alignContent: 'center',
					color: paper,
					backgroundColor: vermilion,
					borderRadius: 35,
				}),
			],
			{ width, alignItems: 'flex-start', marginBottom: 10 },
		),
		art(
			'beacon',
			'A striped lighthouse above a rock shelf at sunset, with sea thrift in the foreground.',
			width,
		),
		new Row(
			[
				label('GREBE POINT   /   06:00 – 18:00', {
					writingMode: 'sideways-lr',
					width: 42,
					height: 193,
					textAlign: 'center',
					alignContent: 'center',
					backgroundColor: ink,
					color: sea,
					borderBottomLeftRadius: 24,
				}),
				new Column(
					[
						label('A POCKET ATLAS OF THE INTERTIDAL', { color: rust }),
						new Text('Six hours of borrowed land', {
							fontSize: 27,
							fontWeight: 'bold',
							color: ink,
							marginTop: 5,
							marginBottom: 7,
						}),
						new Paragraph(
							[
								{
									text: 'At noon the harbour steps lead nowhere. ',
									fontWeight: 'bold',
								},
								{
									text: 'Beyond the bottom tread, a path of wet basalt runs out to the beacon. Walk it slowly. In every hollow, the sea has left a small, inhabited room. By supper the path will be gone.',
								},
							],
							{ ...prose, fontSize: 13 },
						),
					],
					{
						width: width - 54,
						height: 193,
						padding: '6mm',
						backgroundColor: sand,
						borderTop: '2pt solid #102d3c',
						borderRight: '5pt solid #378f8b',
						borderBottom: '9pt solid #ed5639',
						borderLeft: '1pt solid #ac351f',
						borderTopLeftRadius: 4,
						borderTopRightRadius: 45,
						borderBottomRightRadius: 16,
						borderBottomLeftRadius: 29,
					},
				),
			],
			{ width, marginTop: 14 },
		),
		new Row(
			[
				'02   /   SPECIMENS',
				'03–04   /   FIELD LOG',
				'05   /   TIDE FOLDOUT',
			].map((text) => label(text, { color: teal })),
			{ width, marginTop: 10 },
		),
	]);
}

const plates = [
	[
		'star',
		'Common starfish',
		'Asterias rubens',
		'A slow pursuit',
		'Hundreds of tube feet grip the two halves of a mussel shell. Even a hairline opening is enough for the starfish to slip part of its stomach inside.',
		'BENEATH THE LEDGE',
	],
	[
		'urchin',
		'Edible urchin',
		'Echinus esculentus',
		'A five-toothed grazer',
		'The mouth sits underneath the animal. Its five teeth scrape the rock for algae, leaving pale tracks through the thin green film.',
		'DEEP POOLS',
	],
	[
		'limpet',
		'Common limpet',
		'Patella vulgata',
		'A perfect fit',
		'After grazing, a limpet often returns to the same patch. The rim of its shell fits the bumps in this home scar, keeping a little seawater in.',
		'EXPOSED STONE',
	],
	[
		'anemone',
		'Beadlet anemone',
		'Actinia equina',
		'Two disguises',
		'Underwater a crown of tentacles opens like a flower. At low tide the same animal folds into a glossy red button.',
		'SHADED CREVICES',
	],
];

function specimens(width: number) {
	const card = (width - 15) / 2;
	return new Column(
		[
			label('PLATE A    /    IDENTIFICATION', { color: rust }),
			heading('Four ways to hold on'),
			new Row(
				plates.map(
					([file, name, latin, lead, note, habitat], i) =>
						new Column(
							[
								art(file, name, card),
								new Column(
									[
										label(`${number(i + 1)}    ${name}`, { fontSize: 19 }),
										new Text(latin, {
											fontStyle: 'italic',
											color: teal,
											marginBottom: 6,
										}),
										new Paragraph(
											[
												{ text: `${lead}. `, fontWeight: 'bold', color: rust },
												{ text: note },
											],
											prose,
										),
										label(habitat, { marginTop: 'auto', color: teal }),
									],
									{
										width: card,
										height: 161,
										padding: 12,
										backgroundColor: paper,
										borderBottom: `${i + 2}pt solid #145963`,
										borderBottomRightRadius: 10 + i * 8,
									},
								),
							],
							{ width: card },
						),
				),
				{ width, flexWrap: 'wrap', gap: 15, alignItems: 'flex-start' },
			),
			new Paragraph(
				[
					{ text: 'LOOK CLOSER    /    ', fontWeight: 'bold', color: sea },
					{
						text: 'Count the arms, the rows of spines and the teeth. Two of these animals share a five-part body plan. Which two?',
					},
				],
				{
					...prose,
					width,
					marginTop: 16,
					backgroundColor: ink,
					color: paper,
					padding: 13,
					borderLeft: '6pt solid #ed5639',
				},
			),
		],
		{ width },
	);
}

// One continuous table: the engines decide where to repeat both header rows.
const stations = [
	['Steps', 'Sea slater', 'One slips under a flake of paint.'],
	['Steps', 'Black lichen', 'A dark belt marks the splash zone.'],
	['Wall', 'Sea thrift', 'Pink heads lean away from the wind.'],
	['Wall', 'Periwinkle', 'The shell door is shut tight.'],
	['Wall', 'Barnacles', 'A white crust lines the mortar.'],
	['Shelf', 'Limpet', 'A crescent scar fits the shell rim.'],
	['Shelf', 'Bladderwrack', 'Air bladders lie flat on the stone.'],
	['Shelf', 'Dog whelk', 'Yellow egg capsules fill a crack.'],
	['Gully', 'Shore crab', 'A green claw pulls a strand of weed.'],
	['Gully', 'Sand hopper', 'A dozen leap from a ribbon of kelp.'],
	['Pool A', 'Sea lettuce', 'Sunlight shines through a green sheet.'],
	['Pool A', 'Prawn', 'Two antennae appear before the body.'],
	['Pool A', 'Beadlet anemone', 'Tentacles fold as the water drains.'],
	['Pool B', 'Snakelocks', 'Violet tips wave in the current.'],
	['Pool B', 'Hermit crab', 'An old shell walks against the flow.'],
	['Pool B', 'Edible urchin', 'Shell chips cover the upper spines.'],
	['Beacon', 'Common starfish', 'One arm curls around a mussel.'],
	['Beacon', 'Kelp', 'A holdfast grips the iron ladder.'],
	['Pool B', 'Breadcrumb sponge', 'Tiny chimneys dot a yellow patch.'],
	['Pool B', 'Blue mussel', 'Fine threads tie a cluster together.'],
	['Pool A', 'Goby', 'A shadow darts across the sand.'],
	['Pool A', 'Prawn', 'The empty coat still has eyespots.'],
	['Gully', 'Shore crab', 'A pale moult floats past the bend.'],
	['Gully', 'Sea lettuce', 'A torn edge follows the flood.'],
	['Shelf', 'Bladderwrack', 'The first fronds stand upright.'],
	['Shelf', 'Limpet', 'The dark foot extends past the rim.'],
	['Wall', 'Barnacles', 'Feathery fans sweep the water.'],
	['Wall', 'Periwinkle', 'A silver trail winds up the stone.'],
	['Steps', 'Oystercatcher', 'A single whistle carries over the bay.'],
];

function logbook(width: number) {
	const cells = [
		new TableCell(
			[
				{
					text: 'GREBE POINT     /     WALK 01                                     29 OBSERVATIONS     +     LOCAL TIME',
					fontWeight: 'bold',
					color: rust,
				},
			],
			{ colSpan: 4 },
		),
		...['Ref.', 'Time', 'Station / subject', 'Field note'].map(
			(text) => new TableCell([{ text, fontWeight: 'bold', color: teal }]),
		),
	];
	for (const [i, [site, subject, note]] of stations.entries()) {
		const minutes = 9 * 60 + 20 + i * 10;
		cells.push(
			new TableCell([{ text: number(i + 1), fontWeight: 'bold', color: rust }]),
			new TableCell(
				`${number(Math.floor(minutes / 60))}:${number(minutes % 60)}`,
			),
			new TableCell([
				{ text: `${site}  /  `, color: teal, fontWeight: 'bold' },
				{ text: subject, fontStyle: 'italic', color: ink },
			]),
			new TableCell(note),
		);
	}
	return new Table(cells, {
		width,
		gridTemplateColumns: [38, 54, 174, '1fr'],
		gridTemplateRows: [30, 28, ...stations.map(() => 33)],
		headerRows: 2,
		cellBorderWidth: 0.35,
		cell: { padding: 5 },
		alignItems: 'center',
	});
}

function key(width: number) {
	return new Column(
		[
			label('READ THE RETURN JOURNEY', { color: rust, marginBottom: 8 }),
			new Grid(
				[
					new GridCell(
						[
							{
								text: 'Two visits to the same shelf',
								fontWeight: 'bold',
								color: ink,
							},
						],
						{ colSpan: 3 },
					),
					new GridCell('Ref.'),
					new GridCell('Ebb  /  water falls'),
					new GridCell('Flood  /  water rises'),
					new GridCell('07 + 25'),
					new GridCell('Bladders rest on rock'),
					new GridCell('Fronds lift into the light'),
					new GridCell('05 + 27'),
					new GridCell('Barnacles shut'),
					new GridCell('Feeding fans emerge'),
				],
				{
					gridTemplateColumns: [66, '1fr', '1.15fr'],
					width: width - 36,
					gap: 4,
					cell: { padding: 5 },
					cellBorderWidth: 0,
				},
			),
		],
		{
			width,
			marginTop: 18,
			padding: 16,
			backgroundColor: sea,
			borderTopLeftRadius: 23,
			borderBottomRightRadius: 23,
			breakInside: 'avoid',
		},
	);
}

function foldout(width: number) {
	const heights = [
		4.8, 4.5, 3.8, 2.8, 1.8, 1.1, 0.8, 1.1, 1.8, 2.8, 3.8, 4.5, 4.8,
	];
	const track = (width - 12 * 6) / 13;
	const chart = new Row(
		heights.map(
			(level, i) =>
				new Column(
					[
						label(level.toFixed(1), {
							width: track,
							height: level * 27 + 21,
							marginTop: 'auto',
							alignContent: 'start',
							paddingTop: 7,
							textAlign: 'center',
							color: paper,
							backgroundColor: i === 6 ? rust : i < 6 ? teal : ink,
							borderTopLeftRadius: 14,
							borderTopRightRadius: 3,
						}),
						label(`${number(i + 6)}:00`, {
							width: track,
							textAlign: 'center',
							marginTop: 6,
						}),
					],
					{ width: track, height: 182 },
				),
		),
		{ width, columnGap: 6, alignItems: 'flex-start' },
	);
	const half = (width - 16) / 2;
	return new Page([
		label('FOLDOUT    /    WATER LEVEL IN METRES    +    LOCAL TIME', {
			color: rust,
		}),
		heading('The sea comes back'),
		chart,
		new Row(
			[
				new Column(
					[
						label('READ THE CURVE', { color: teal, marginBottom: 6 }),
						new OrderedList(
							[
								new ListItem('Follow the ebb from 06:00 to noon.', [
									{
										type: 'unordered',
										items: [
											new ListItem('The biggest hourly drop is 1.0 m.'),
											new ListItem('The lowest reading is 0.8 m.'),
										],
									},
								]),
								new ListItem('Read back up the flood to 18:00.'),
							],
							{
								...prose,
								orderedList: { gap: 4, marginLeft: 15 },
								unorderedList: { marginLeft: 16 },
							},
						),
					],
					{
						width: half,
						padding: 16,
						backgroundColor: sand,
						borderLeft: '6pt solid #ed5639',
						borderRadius: 12,
						borderTopLeftRadius: 0,
					},
				),
				new Column(
					[
						label('FIELD NOTE    /    THE ANSWER TO PLATE A', {
							color: sea,
							marginBottom: 6,
						}),
						new Delta(
							[
								{
									insert: 'The starfish and the urchin ',
									attributes: { bold: true },
								},
								{
									insert:
										'are both echinoderms. Picture the five arms curling up to meet above the mouth. The result is close to the shape of an urchin.\n',
								},
								{ insert: 'A shell', attributes: { strike: true } },
								{
									insert: '  A test',
									attributes: { underline: true, bold: true },
								},
								{
									insert: ' is the name for its skeleton.\n',
									attributes: { italic: true },
								},
							],
							{ ...prose, color: paper },
						),
					],
					{
						width: half,
						padding: 16,
						backgroundColor: ink,
						borderTopRightRadius: 26,
						borderBottomLeftRadius: 16,
					},
				),
			],
			{ width, marginTop: 18 },
		),
		new Paragraph(
			[
				{ text: 'Illustrative data only. ', fontWeight: 'bold', color: rust },
				{
					text: 'Grebe Point is fictional. For a real visit, check local conditions and ',
				},
				{
					text: 'official tide predictions.',
					link: 'https://tidesandcurrents.noaa.gov/',
					textDecorationLine: 'underline',
				},
			],
			{ width, marginTop: 17, color: ink, linkStyle: { color: teal } },
		),
	]);
}

export const lowWaterCase: PdfTestCase = {
	name: 'low-water',
	description:
		'An illustrated tidal atlas with specimen plates, a continuous field log and a landscape tide chart.',
	build(renderer) {
		const width = Math.floor(renderer.contentWidth);
		renderer.setHeader(
			label(
				'LOW WATER     /     FIELD ATLAS     +     COASTAL SERIES     /     NO. 01',
				{
					color: teal,
				},
			),
			{ marginBottom: 14 },
		);
		renderer.setFooter(
			({ pageNumber, totalPages }) =>
				new Row(
					[
						label('GREBE POINT     /     NORTH SHORE', { color: teal }),
						label(`${number(pageNumber)}    /    ${number(totalPages)}`),
					],
					{
						width: Math.floor(renderer.contentWidth),
						paddingTop: 7,
						borderTop: '1pt solid #145963',
						alignItems: 'flex-start',
					},
				),
			{ marginTop: 12 },
		);
		renderer.addNodes([
			cover(width),
			specimens(width),
			new PageBreak(),
			label('TRANSECT B    /    09:20 – 14:00', { color: rust }),
			heading('Out on the basalt'),
			new Paragraph(
				'From the harbour steps to the beacon and back. Each entry records one sighting at ten-minute intervals. Look for the changes on the return walk.',
				{ ...prose, width, marginBottom: 15 },
			),
			logbook(width),
			key(width),
		]);
		renderer.addPage(() => foldout(Math.floor(renderer.contentWidth)), {
			size: 'a4 landscape',
		});
	},
};
