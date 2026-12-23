import assert from 'node:assert/strict';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { expect, it } from 'vitest';
import { Delta, OrderedList, Paragraph, UnorderedList } from '../../index.ts';
import { Renderer as JsPdfRenderer } from '../../jspdf.ts';
import { Renderer } from '../../typst.ts';
import { deltaToTypst, renderTypst } from '../../typst-util.ts';
import { renderPdf } from '../render-pdf.ts';

import { firstPage, testEngines } from './helpers.ts';

it('rejects a nested list without a parent item', () => {
	expect(() => new UnorderedList([new OrderedList(['Orphan'])])).toThrow(
		/preceding text item/,
	);
});

testEngines(
	'$name nests styled lists and restarts consecutive numbered lists',
	async ({ engine, name }) => {
		const url = 'https://example.com/ink';
		const renderer = new engine.Renderer({ fontSize: 14 }).add(
			new OrderedList([
				'Start',
				new UnorderedList(
					[
						[{ text: 'Ink', fontWeight: 'bold', href: url }],
						new OrderedList(['Blue', 'Red']),
						'Paper',
					],
					{ fontSize: 10, lineHeight: 2, gap: 3 },
				),
				new OrderedList(['Test']),
				new OrderedList(['Other']),
				'End',
			]),
		);
		const { items, text, links, structure } = await firstPage(
			new Uint8Array(await renderPdf(renderer)),
		);
		expect(text.join('').replace(/\s|•/g, '')).toBe(
			'1.StartInk1.Blue2.RedPaper1.Test1.Other2.End',
		);
		expect(links).toContain(url);
		const find = (label: string) => {
			const item = items.find((i) => i.str.includes(label));
			assert(item, label);
			return item;
		};
		expect(find('Blue').height).toBeCloseTo(10);
		expect(find('Blue').transform[5] - find('Red').transform[5]).toBeCloseTo(
			23,
		);
		expect(find('Blue').transform[4]).toBeGreaterThan(find('Ink').transform[4]);
		expect(find('Other').transform[4]).toBeCloseTo(find('Test').transform[4]);
		expect(find('End').height).toBeCloseTo(14);
		if (name === 'Typst') {
			const tags = JSON.stringify(structure);
			expect(tags.match(/"role":"L"/g)).toHaveLength(5);
			expect(tags.match(/"role":"LI"/g)).toHaveLength(8);
		}
	},
);

testEngines(
	'$name continues nested numbering across pages and resumes the parent',
	async ({ engine }) => {
		const labels = Array.from({ length: 35 }, (_, i) => `Entry${i}`);
		const renderer = new engine.Renderer({
			size: [240, 210],
			fontSize: 12,
		}).add(new OrderedList(['Begin', new OrderedList(labels), 'Finish']));
		const task = getDocument({
			data: new Uint8Array(await renderPdf(renderer)),
		});
		try {
			const pdf = await task.promise;
			expect(pdf.numPages).toBeGreaterThan(2);
			let text = '';
			for (let number = 1; number <= pdf.numPages; number++) {
				const { items } = await (await pdf.getPage(number)).getTextContent();
				for (const item of items) if ('str' in item) text += item.str;
			}
			expect(text.replace(/\s/g, '')).toBe(
				`1.Begin${labels.map((label, i) => `${i + 1}.${label}`).join('')}2.Finish`,
			);
		} finally {
			await task.destroy();
		}
	},
);

it('aligns the outer list with body text and indents nested items without losing numbering', async () => {
	const renderer = new Renderer({ lang: 'de' });
	renderer.add(
		new Delta(
			[
				{ insert: 'Ausgangslage' },
				{ insert: '\n', attributes: { header: 2 } },
				{ insert: 'Erste Maßnahme\n', attributes: { list: 'ordered' } },
				{ insert: 'Unterpunkt\n', attributes: { list: 'bullet', indent: 1 } },
				{ insert: 'Letzter Listeneintrag\n', attributes: { list: 'ordered' } },
				{ insert: 'Absatz nach der Liste\n' },
			],
			{ fontSize: 9, lineHeight: 1.5, textAlign: 'justify' },
		),
	);
	const { items } = await firstPage(new Uint8Array(await renderPdf(renderer)));
	const find = (text: string) => {
		const item = items.find((item) => item.str.includes(text));
		assert(item, text);
		return item;
	};
	const last = find('Letzter Listeneintrag');
	const next = find('Absatz nach der Liste');
	const firstMarker = items.find((item) => item.str.trim() === '1.');
	const lastMarker = items.find((item) => item.str.trim() === '2.');
	expect(firstMarker?.transform[4]).toBeCloseTo(next.transform[4], 2);
	expect(lastMarker?.transform[4]).toBeCloseTo(next.transform[4], 2);
	const nesting =
		find('Unterpunkt').transform[4] - find('Erste Maßnahme').transform[4];
	expect(nesting).toBeGreaterThan(10);
	expect(nesting).toBeLessThan(20);
	expect(last.transform[5] - next.transform[5]).toBeGreaterThan(next.height);
});

it.each(['jspdf', 'typst', 'typst-util'])(
	'aligns double-digit and wrapped list items, with configurable spacing in %s',
	async (backend) => {
		const firstLink = 'https://example.org/first-item';
		const link = 'https://example.org/tenth-item';
		const ops = [
			{ insert: '1.\n10.\nWelcome\n' },
			{
				insert: 'Alpha words leading almost all the way to the edge',
				attributes: { link: firstLink },
			},
			{ insert: '\n', attributes: { list: 'ordered' as const } },
			...Array.from({ length: 9 }, (_, i) => [
				{
					insert: `Value ${i + 2}`,
					attributes: { link: i === 8 ? link : undefined },
				},
				{ insert: '\n', attributes: { list: 'ordered' as const } },
			]).flat(),
		];
		async function render(gap: number) {
			if (backend === 'jspdf') {
				const renderer = new JsPdfRenderer({ orderedList: { gap: gap + 1 } });
				return new Uint8Array(
					await renderPdf(
						renderer.add(
							new Delta(ops, {
								width: 128,
								orderedList: { gap },
							}),
						),
					),
				);
			}
			if (backend === 'typst') {
				const renderer = new Renderer({ orderedList: { gap } });
				return new Uint8Array(
					await renderPdf(renderer.add(new Delta(ops, { width: 128 }))),
				);
			}
			return renderTypst(
				`#set page(width: 158pt, height: 600pt, margin: 15pt)\n${deltaToTypst(ops, { fontSize: 12, orderedList: { gap } })}`,
			);
		}
		const [tight, spaced] = await Promise.all(
			[0, 8].map(async (gap) => firstPage(await render(gap))),
		);
		type Items = typeof tight.items;
		const label = (items: Items, text: string) => {
			const item = items.find((item) => item.str.trim().startsWith(text));
			assert(item, text);
			return item;
		};
		const continuation = spaced.items.find((item) =>
			item.str.endsWith('the edge'),
		);
		const welcome = label(spaced.items, 'Welcome');
		assert(continuation);
		const [controlOne, controlTen] = spaced.items.filter(
			({ str, transform }) => str.trim() && transform[5] > welcome.transform[5],
		);
		const listItems = spaced.items.filter(
			({ transform }) => transform[5] < welcome.transform[5],
		);
		const first = label(listItems, '1.');
		const last = label(listItems, '10.');
		expect(last.transform[4]).toBeCloseTo(welcome.transform[4], 2);
		expect(first.transform[4] + controlOne.width).toBeCloseTo(
			last.transform[4] + controlTen.width,
			2,
		);
		// PDF.js can combine the marker and body into one text item. The
		// explicit link annotations still start at the exact body position.
		const firstBody = spaced.annotations.find(({ url }) => url === firstLink);
		const tenth = spaced.annotations.find(({ url }) => url === link);
		expect(continuation.transform[4]).toBeCloseTo(firstBody.rect[0], 1);
		expect(tenth.rect[0]).toBeCloseTo(firstBody.rect[0], 1);
		const advance = (items: Items) =>
			label(items, '9.').transform[5] -
			label([...items].reverse(), '10.').transform[5];
		expect(advance(spaced.items) - advance(tight.items)).toBeCloseTo(8, 1);
	},
);

testEngines(
	'$name aligns rich lines and links without moving the marker column',
	async ({ engine }) => {
		const renderer = new engine.Renderer({
			margin: 20,
			orderedList: { paddingLeft: 6 },
			lang: 'en-GB',
		});
		for (const textAlign of ['left', 'center', 'right'] as const) {
			const settings = { width: 160, textAlign };
			renderer.add(
				new Paragraph(
					[
						{ text: 'Rich', fontWeight: 'bold' },
						{ text: ' link', href: 'https://example.org/' },
					],
					settings,
				),
				new OrderedList(
					[
						'First',
						new UnorderedList(['Sub']),
						new UnorderedList(['Override'], { textAlign: 'left' }),
					],
					{ ...settings, paddingLeft: 10 },
				),
				new Delta(
					[
						{ insert: 'Last' },
						{ insert: '\n', attributes: { list: 'ordered' } },
					],
					{ ...settings, orderedList: { paddingLeft: 15 } },
				),
			);
		}
		const { items, annotations } = await firstPage(
			new Uint8Array(await renderPdf(renderer)),
		);
		const labels = (name: string) =>
			items.filter((item) => item.str.trim() === name);
		const [left, center, right] = labels('Sub');
		expect(right.transform[4] + right.width).toBeCloseTo(180, 1);
		expect(center.transform[4] + center.width / 2).toBeCloseTo(
			(left.transform[4] + 180) / 2,
			1,
		);
		expect(labels('Override')).toHaveLength(3);
		for (const item of labels('Override'))
			expect(item.transform[4]).toBeCloseTo(left.transform[4], 1);
		const markers = items.filter((item) => item.str.startsWith('1.'));
		expect(markers.map((i) => Math.round(i.transform[4]))).toEqual([
			30, 35, 30, 35, 30, 35,
		]);
		for (const label of ['First', 'Last']) {
			const end = labels(label).at(-1);
			assert(end);
			expect(end.transform[4] + end.width).toBeCloseTo(180, 1);
		}
		const rich = items.filter((item) => item.str.startsWith('Rich'));
		const edges = annotations.map((a) => a.rect[2]).sort((a, b) => a - b);
		expect(rich[0].transform[4]).toBeCloseTo(20, 1);
		expect((rich[1].transform[4] + edges[1]) / 2).toBeCloseTo(100, 1);
		expect(edges[2]).toBeCloseTo(180, 1);
	},
);

testEngines(
	'$name right-aligns each wrapped line independently',
	async ({ engine }) => {
		const renderer = new engine.Renderer({ margin: 20 }).add(
			new Paragraph('Alpha beta gamma delta', {
				width: 65,
				textAlign: 'right',
			}),
		);
		const { items } = await firstPage(
			new Uint8Array(await renderPdf(renderer)),
		);
		const lines = items.filter((i) => i.str.trim());
		expect(lines.length).toBeGreaterThan(1);
		for (const line of lines)
			expect(line.transform[4] + line.width).toBeCloseTo(85, 1);
	},
);

testEngines(
	'$name applies list padding once per level and keeps Delta box padding separate',
	async ({ engine }) => {
		const renderer = new engine.Renderer({
			margin: 20,
			orderedList: { paddingLeft: 9 },
		}).add(
			new OrderedList(['Default']),
			new OrderedList(['Shorthand'], { padding: 5 }),
			new OrderedList(['Side'], { padding: 5, paddingLeft: 0 }),
			new OrderedList(
				[
					'Parent',
					new OrderedList(['A'], { paddingLeft: 0 }),
					new OrderedList(['B']),
					new OrderedList(['C'], { paddingLeft: '0.25in' }),
				],
				{ paddingLeft: 12 },
			),
			new Delta(
				[
					{ insert: 'Delta' },
					{ insert: '\n', attributes: { list: 'ordered' } },
				],
				{ paddingLeft: 4, orderedList: { paddingLeft: 7 } },
			),
		);
		const { items } = await firstPage(
			new Uint8Array(await renderPdf(renderer)),
		);
		const positions = items
			.filter((i) => i.str.startsWith('1.'))
			.map((i) => i.transform[4]);
		const [defaults, shorthand, side, parent, a, b, c, delta] = positions;
		expect([defaults, shorthand, side, parent, delta].map(Math.round)).toEqual([
			29, 25, 20, 32, 31,
		]);
		expect(b - a).toBeCloseTo(9, 1);
		expect(c - a).toBeCloseTo(18, 1);
	},
);

testEngines(
	'$name keeps ordered and unordered list styles independent',
	async ({ engine }) => {
		const url = 'https://example.org/';
		const markers = ['one', 'two', 'three', 'four'];
		async function render(custom: boolean) {
			const renderer = new engine.Renderer(
				custom
					? {
							orderedList: { paddingLeft: 11, gap: 19 },
							unorderedList: { paddingLeft: 23, gap: 8 },
						}
					: {},
			);
			const ops = markers.flatMap((name, index) => [
				{ insert: name, attributes: { link: `${url}${name}` } },
				{
					insert: '\n',
					attributes: {
						list: index < 2 ? ('ordered' as const) : ('bullet' as const),
					},
				},
			]);
			renderer.add(new Delta(ops, custom ? { orderedList: { gap: 3 } } : {}));
			const { annotations } = await firstPage(
				new Uint8Array(await renderPdf(renderer)),
			);
			return markers.map(
				(name) =>
					annotations.find(({ url: link }) => link === `${url}${name}`).rect,
			);
		}
		const [baseline, custom] = await Promise.all([render(false), render(true)]);
		for (const [index, indent, gap] of [
			[0, 11, 3],
			[2, 23, 8],
		]) {
			expect(custom[index][0] - baseline[index][0]).toBeCloseTo(indent, 1);
			expect(custom[index + 1][0] - baseline[index + 1][0]).toBeCloseTo(
				indent,
				1,
			);
			const baselineAdvance = baseline[index][3] - baseline[index + 1][3];
			expect(
				custom[index][3] - custom[index + 1][3] - baselineAdvance,
			).toBeCloseTo(gap, 1);
		}
	},
);
