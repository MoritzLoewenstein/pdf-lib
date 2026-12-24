import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { expect, it } from 'vitest';
import { Cell, Column, Grid, Node, Row, Table, Text } from '../../index.ts';
import { Renderer as Direct } from '../../typst-direct.ts';
import { renderPdf } from '../render-pdf.ts';

import { pagePixels, testEngines } from './helpers.ts';

// 40 × 20 PNG, red on the left and blue on the right.
const twoTone =
	'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACgAAAAUCAIAAABwJOjsAAAAKklEQVRIx2P8z0A+YGQgXzcTBfZSBEYtHrV41OJRi0ctHrV41OJRi+kPAGYwAicCIy4QAAAAAElFTkSuQmCC';
const red = [255, 0, 0],
	blue = [0, 0, 255],
	green = [0, 255, 0],
	white = [255, 255, 255];

it('centers and clips a shared Direct cover inside each table border', async () => {
	const renderer = new Direct({ size: [260, 140], margin: 10 });
	renderer.add(
		new Table(
			['A', 'B', 'C', 'D'].map((s) => new Cell(s)),
			{
				gridTemplateColumns: [80, '1fr'],
				cell: {
					padding: 8,
					borderWidth: 4,
					backgroundColor: '#00ff00',
					backgroundImage: twoTone,
					backgroundSize: 'cover',
					backgroundPosition: 'center',
					backgroundRepeat: 'no-repeat',
				},
			},
		),
	);
	const task = getDocument({ data: new Uint8Array(await renderPdf(renderer)) });
	try {
		const pixel = await pagePixels(await task.promise, 1);
		for (const y of [16, 53]) {
			expect(pixel(40, y)).toEqual(red);
			expect(pixel(60, y)).toEqual(blue);
			expect(pixel(90, y)).toEqual([0, 0, 0]);
			expect(pixel(150, y)).toEqual(red);
			expect(pixel(190, y)).toEqual(blue);
			expect(pixel(255, y)).toEqual(white);
		}
	} finally {
		await task.destroy();
	}
});

testEngines(
	'$name sizes, positions and clips background images behind content',
	async ({ engine }) => {
		const renderer = new engine.Renderer({
			size: [200, 320],
			margin: 20,
			backgroundImage: twoTone,
			backgroundSize: '20pt auto',
			backgroundPosition: 'bottom right',
			backgroundRepeat: 'no-repeat',
		});
		const box = {
			width: 100,
			height: 80,
			backgroundImage: twoTone,
			backgroundColor: '#00ff00',
			backgroundRepeat: 'no-repeat',
		} as const;
		renderer.add(
			new Node({
				...box,
				backgroundSize: 'contain',
				backgroundPosition: 'bottom',
			}),
		);
		renderer.add(
			new Node({
				...box,
				backgroundSize: 'cover',
				backgroundPosition: 'right center',
				borderRadius: 18,
				border: '4pt solid #000',
			}),
		);
		renderer.add(
			new Column({
				...box,
				height: undefined,
				padding: 10,
				backgroundSize: '50% auto',
				backgroundPosition: 'left top',
				backgroundPositionX: '100%',
				backgroundPositionY: 'bottom',
			}).add(new Node({ height: 60, width: 10, backgroundColor: '#000' })),
		);
		const task = getDocument({
			data: new Uint8Array(await renderPdf(renderer)),
		});
		try {
			const pixel = await pagePixels(await task.promise, 1);
			expect(pixel(10, 10)).toEqual(white);
			expect(pixel(185, 315)).toEqual(red);
			expect(pixel(40, 32)).toEqual(green);
			expect(pixel(40, 65)).toEqual(red);
			expect(pixel(100, 65)).toEqual(blue);
			expect(pixel(21, 101)).toEqual(white);
			expect(pixel(70, 102)).toEqual([0, 0, 0]);
			expect(pixel(35, 140)).toEqual(red);
			expect(pixel(55, 140)).toEqual(blue);
			expect(pixel(124, 140)).toEqual(white);
			expect(pixel(35, 220)).toEqual([0, 0, 0]);
			expect(pixel(80, 220)).toEqual(green);
			expect(pixel(80, 250)).toEqual(red);
			expect(pixel(110, 250)).toEqual(blue);
		} finally {
			await task.destroy();
		}
	},
);

testEngines(
	'$name repeats partial tiles from an offset on the selected axes',
	async ({ engine }) => {
		const renderer = new engine.Renderer({ margin: 20 });
		for (const backgroundRepeat of [
			'repeat-x',
			'repeat-y',
			'repeat',
			'no-repeat',
		] as const)
			renderer.add(
				new Node({
					width: 100,
					height: 60,
					backgroundImage: twoTone,
					backgroundPosition: [10, 10],
					backgroundRepeat,
				}),
			);
		const task = getDocument({
			data: new Uint8Array(await renderPdf(renderer)),
		});
		try {
			const pixel = await pagePixels(await task.promise, 1);
			for (const [i, x, y] of [
				[0, true, false],
				[1, false, true],
				[2, true, true],
				[3, false, false],
			] as const) {
				const top = 20 + i * 60;
				expect(pixel(40, top + 20)).toEqual(red);
				expect(pixel(25, top + 20)).toEqual(x ? blue : white);
				expect(pixel(80, top + 20)).toEqual(x ? red : white);
				expect(pixel(40, top + 5)).toEqual(y ? red : white);
				expect(pixel(80, top + 40)).toEqual(x && y ? red : white);
			}
		} finally {
			await task.destroy();
		}
	},
);

testEngines(
	'$name rejects blank page and box image sources',
	async ({ engine }) => {
		expect(() => new engine.Renderer({ backgroundImage: '' })).toThrow(
			/backgroundImage/,
		);
		const renderer = new engine.Renderer();
		renderer.add(new Node({ height: 10, backgroundImage: '  ' }));
		const result = await renderer.toArrayBuffer();
		expect(result.pdf).toBeNull();
		expect(result.diagnostics.errors[0].message).toMatch(/backgroundImage/);
	},
);

testEngines(
	'$name resolves signed offsets, repeated templates and explicit page stretching',
	async ({ engine }) => {
		const renderer = new engine.Renderer({
			size: [200, 240],
			margin: 20,
			backgroundImage: twoTone,
			backgroundSize: '100% 100%',
			backgroundRepeat: 'no-repeat',
		});
		for (let i = 0; i < 3; i++)
			renderer.add(
				new Node({
					width: 140,
					height: 60,
					backgroundColor: '#00ff00',
					backgroundImage: twoTone,
					backgroundSize: 'auto 50%',
					backgroundPosition: '-25% 100%',
					backgroundRepeat: 'no-repeat',
				}),
			);
		const task = getDocument({
			data: new Uint8Array(await renderPdf(renderer)),
		});
		try {
			const pixel = await pagePixels(await task.promise, 1);
			expect(pixel(35, 5)).toEqual(red);
			expect(pixel(125, 5)).toEqual(blue);
			// Each tile is 60 × 30, starting 20pt to the left of the box.
			for (const top of [20, 80, 140]) {
				expect(pixel(25, top + 20)).toEqual(green);
				expect(pixel(25, top + 40)).toEqual(red);
				expect(pixel(45, top + 40)).toEqual(blue);
				expect(pixel(65, top + 40)).toEqual(green);
			}
		} finally {
			await task.destroy();
		}
	},
);

testEngines(
	'$name aligns backgrounds to stretched text and fit-content widths',
	async ({ engine }) => {
		const renderer = new engine.Renderer({ margin: 20 });
		const image = {
			backgroundImage: twoTone,
			backgroundPosition: 'bottom right',
			backgroundRepeat: 'no-repeat',
		} as const;
		renderer.add(
			new Row(
				[
					new Text('Label', { ...image, width: 100, paddingLeft: 5 }),
					new Node({ width: 60, height: 80 }),
				],
				{ alignItems: 'stretch' },
			),
			new Text('Label', {
				...image,
				width: 'fit-content',
				paddingRight: 50,
				height: 60,
				backgroundSize: '100% 20pt',
			}),
		);
		const task = getDocument({
			data: new Uint8Array(await renderPdf(renderer)),
		});
		try {
			const pixel = await pagePixels(await task.promise, 1);
			expect(pixel(110, 65)).toEqual(white);
			expect(pixel(90, 90)).toEqual(red);
			expect(pixel(110, 90)).toEqual(blue);
			expect(pixel(30, 150)).toEqual(red);
			expect(pixel(80, 150)).toEqual(blue);
			expect(pixel(130, 150)).toEqual(white);
		} finally {
			await task.destroy();
		}
	},
);

testEngines(
	'$name stretches cell images, fills and links across row fragments',
	async ({ engine }) => {
		for (const count of [6, 28]) {
			const renderer = new engine.Renderer({ size: [180, 190], margin: 10 });
			const href = count === 28 ? 'https://example.org/' : undefined;
			renderer.add(
				new Node({ height: 100 }),
				new Row([
					new Text('X', {
						width: 60,
						href,
						backgroundColor: '#00ff00',
						backgroundImage: twoTone,
						backgroundSize: '40pt 100%',
						backgroundRepeat: 'no-repeat',
					}),
					new Text(Array(count).fill('A').join('\n'), { width: 80 }),
				]),
			);
			const task = getDocument({
				data: new Uint8Array(await renderPdf(renderer)),
			});
			try {
				const pdf = await task.promise;
				const lines = count === 6 ? [4, 2] : [4, 10, 10, 4];
				expect(pdf.numPages).toBe(lines.length);
				for (const [i, n] of lines.entries()) {
					const pixel = await pagePixels(pdf, i + 1);
					const top = i === 0 ? 110 : 10;
					const bottom = Math.round(top + n * 16.8);
					for (const y of [top + 3, bottom - 4]) {
						expect(pixel(24, y)).toEqual(red);
						expect(pixel(40, y)).toEqual(blue);
						expect(pixel(60, y)).toEqual(green);
					}
					expect(pixel(40, bottom + 4)).toEqual(white);
					const annotations = await (await pdf.getPage(i + 1)).getAnnotations();
					expect(annotations).toMatchObject(href ? [{ url: href }] : []);
					if (href) {
						const [left, low, right, high] = annotations[0].rect;
						expect([left, right, high]).toEqual([10, 70, 190 - top]);
						expect(Math.abs(190 - low - bottom)).toBeLessThanOrEqual(3);
					}
				}
			} finally {
				await task.destroy();
			}
		}
	},
);

testEngines(
	'$name paints grid gutters, cell defaults and the closing node independently',
	async ({ engine }) => {
		const renderer = new engine.Renderer({
			size: [180, 200],
			margin: 10,
			gridCell: { backgroundColor: '#ff0000' },
		});
		renderer.add(
			new Grid(
				[
					new Cell(
						new Node({ width: 10, height: 10, backgroundColor: '#000' }),
						{
							backgroundImage: twoTone,
							backgroundRepeat: 'no-repeat',
							backgroundPosition: 'right bottom',
							padding: [3, 5, 7, 9],
						},
					),
					new Cell(''),
					new Cell('Label'),
					new Cell('Item', { backgroundColor: null }),
				],
				{
					gridTemplateColumns: '1fr 1fr',
					gridTemplateRows: [50, 40],
					gap: 10,
					padding: 5,
					backgroundImage: twoTone,
					backgroundSize: '100% 100%',
					backgroundRepeat: 'no-repeat',
					cell: { backgroundColor: '#00ff00', borderWidth: 0 },
					emptyCells: 'hide',
					alignItems: 'end',
				},
			),
		);
		renderer.setEndOfDocument(
			new Node({ width: 60, height: 30, backgroundColor: '#00ff00' }),
		);
		const task = getDocument({
			data: new Uint8Array(await renderPdf(renderer)),
		});
		try {
			const pdf = await task.promise;
			expect(pdf.numPages).toBe(1);
			const pixel = await pagePixels(pdf, 1);
			expect(pixel(20, 20)).toEqual(green);
			expect(pixel(28, 54)).toEqual([0, 0, 0]);
			expect(pixel(50, 60)).toEqual(red);
			expect(pixel(81, 62)).toEqual(blue);
			expect(pixel(110, 35)).toEqual(blue);
			expect(pixel(40, 70)).toEqual(red);
			expect(pixel(40, 80)).toEqual(green);
			expect(pixel(150, 80)).toEqual(blue);
			expect(pixel(30, 175)).toEqual(green);
			expect(pixel(90, 175)).toEqual(white);
		} finally {
			await task.destroy();
		}
	},
);

testEngines(
	'$name restarts cell tiles after gaps, keeps borders visible and honors overrides',
	async ({ engine }) => {
		const renderer = new engine.Renderer({ size: [180, 200], margin: 10 });
		renderer.add(
			new Table(
				[
					new Cell(''),
					new Cell('', { padding: 0 }),
					new Cell('', { backgroundImage: null }),
					new Cell('', {
						backgroundSize: 'cover',
						backgroundPosition: 'center',
						backgroundRepeat: 'no-repeat',
					}),
				],
				{
					gridTemplateColumns: [60, 80],
					gridTemplateRows: [40, 60],
					gap: 10,
					cell: {
						borderWidth: 4,
						backgroundImage: twoTone,
						backgroundSize: '20pt 10pt',
					},
				},
			),
		);
		const task = getDocument({
			data: new Uint8Array(await renderPdf(renderer)),
		});
		try {
			const pixel = await pagePixels(await task.promise, 1);
			expect(pixel(11, 30)).toEqual([0, 0, 0]);
			expect(pixel(15, 30)).toEqual(red);
			expect(pixel(25, 30)).toEqual(blue);
			expect(pixel(75, 30)).toEqual(white);
			expect(pixel(85, 30)).toEqual(red);
			expect(pixel(95, 30)).toEqual(blue);
			expect(pixel(25, 80)).toEqual(white);
			expect(pixel(110, 80)).toEqual(red);
			expect(pixel(130, 80)).toEqual(blue);
		} finally {
			await task.destroy();
		}
	},
);

testEngines(
	'$name repeats spanning cell images and table backgrounds on every page',
	async ({ engine }) => {
		const renderer = new engine.Renderer({
			size: [180, 200],
			margin: 20,
			tableCell: { backgroundColor: '#00ff00' },
		});
		renderer.add(
			new Table(
				[
					new Cell('Header', {
						colSpan: 2,
						backgroundImage: twoTone,
						backgroundSize: '100% 100%',
						backgroundRepeat: 'no-repeat',
					}),
					new Cell('A'),
					new Cell(''),
					new Cell('B'),
					new Cell(''),
				],
				{
					gridTemplateColumns: '1fr 1fr',
					gridTemplateRows: [40, 80, 80],
					headerRows: 1,
					columnGap: 10,
					backgroundImage: twoTone,
					cell: { borderWidth: '2pt' },
				},
			),
		);
		const task = getDocument({
			data: new Uint8Array(await renderPdf(renderer)),
		});
		try {
			const pdf = await task.promise;
			expect(pdf.numPages).toBe(2);
			for (const page of [1, 2]) {
				const pixel = await pagePixels(pdf, page);
				expect(pixel(75, 50)).toEqual(red);
				expect(pixel(110, 50)).toEqual(blue);
				expect(pixel(86, 50)).toEqual(red);
				expect(pixel(90, 90)).toEqual(blue);
				expect(pixel(130, 90)).toEqual(green);
				expect(pixel(120, 60)).toEqual([0, 0, 0]);
			}
		} finally {
			await task.destroy();
		}
	},
);

testEngines(
	'$name clones backgrounds on each page fragment without changing pagination',
	async ({ engine }) => {
		const renderer = new engine.Renderer({
			margin: 20,
			size: [180, 200],
			backgroundImage: twoTone,
		});
		const column = new Column({
			width: 120,
			backgroundColor: '#00ff00',
			backgroundImage: twoTone,
			backgroundPosition: 'right bottom',
			backgroundRepeat: 'no-repeat',
		});
		for (const label of ['One', 'Two', 'Three'])
			column.add(new Text(label, { height: 70 }));
		renderer.add(column);
		const task = getDocument({
			data: new Uint8Array(await renderPdf(renderer)),
		});
		try {
			const pdf = await task.promise;
			expect(pdf.numPages).toBe(2);
			for (const [page, bottom] of [
				[1, 160],
				[2, 90],
			]) {
				const pixel = await pagePixels(pdf, page);
				expect(pixel(5, 5)).toEqual(red);
				// Renderer defaults match boxes: 40pt tiles, starting at the page origin.
				expect(pixel(25, 5)).toEqual(blue);
				expect(pixel(45, 5)).toEqual(red);
				expect(pixel(170, 190)).toEqual(red);
				expect(pixel(110, bottom - 30)).toEqual(green);
				expect(pixel(110, bottom - 10)).toEqual(red);
				expect(pixel(130, bottom - 10)).toEqual(blue);
			}
		} finally {
			await task.destroy();
		}
	},
);
