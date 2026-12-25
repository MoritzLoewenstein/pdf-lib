import { expect, it } from 'vitest';
import { Text } from '../../index.ts';
import { Renderer as JsPdfRenderer } from '../../jspdf.ts';
import { Renderer } from '../../typst.ts';
import { renderPdf } from '../render-pdf.ts';

import { firstPage, testEngines } from './helpers.ts';

testEngines('$name applies a text limit in the header', async ({ engine }) => {
	const renderer = new engine.Renderer();
	const header = () =>
		new Text('One\nTwo\nThree', {
			height: 28,
			fontSize: 10,
			textOverflow: 'ellipsis',
		});
	if (renderer instanceof JsPdfRenderer) renderer.setHeader(header);
	else renderer.setHeader(header());
	renderer.add(new Text('Body'));
	const { text } = await firstPage(new Uint8Array(await renderPdf(renderer)));
	expect(text).toContain('Two…');
	expect(text).not.toContain('Three');
});

testEngines(
	'$name rejects invalid line clamps and tracking lengths',
	async ({ engine }) => {
		for (const options of [
			{ lineClamp: 0 },
			{ lineClamp: 1.5 },
			{ lineClamp: Infinity },
			{ letterSpacing: NaN },
		]) {
			const renderer = new engine.Renderer();
			const { pdf, diagnostics } = await renderer
				.add(new Text('Title', options))
				.toUint8Array();
			expect(pdf).toBeNull();
			expect(diagnostics.errors[0]?.code).toBe('invalid-geometry');
		}
	},
);

it('Typst uses the shaped width for ellipsis even when individual letters are wider', async () => {
	const renderer = new Renderer({ fontSize: 12 });
	const prefix = 'AV'.repeat(24);
	const { width } = await renderer.measure(new Text(`${prefix}…`));
	const [a, v, marker] = await Promise.all(
		['A', 'V', '…'].map((char) => renderer.measure(new Text(char))),
	);
	expect((a.width + v.width) * 24 + marker.width).toBeGreaterThan(
		width + v.width,
	);
	renderer.add(
		new Text(`${prefix}WWWW`, {
			width: width + 0.01,
			whiteSpace: 'nowrap',
			textOverflow: 'ellipsis',
		}),
	);
	const { text } = await firstPage(new Uint8Array(await renderPdf(renderer)));
	expect(text.join('')).toBe(`${prefix}…`);
});

testEngines(
	'$name shows all complete lines before ellipsizing at the fixed height',
	async ({ engine }) => {
		const renderer = new engine.Renderer({ fontSize: 10, lineHeight: 1.4 });
		const prose = 'A long description with many words. '.repeat(15);
		renderer.add(
			new Text(prose, { height: 44, padding: 8, textOverflow: 'ellipsis' }),
		);
		renderer.add(
			new Text('First\nSecond', { height: 28, textOverflow: 'ellipsis' }),
		);
		renderer.add(new Text('A\nB\nC', { textOverflow: 'ellipsis' }));
		renderer.add(
			new Text('X\nY\nZ', {
				height: 27,
				lineClamp: 3,
				textOverflow: 'ellipsis',
			}),
		);
		renderer.add(new Text('Hidden', { height: 13, textOverflow: 'ellipsis' }));
		const { text } = await firstPage(new Uint8Array(await renderPdf(renderer)));
		expect(text).toEqual([
			expect.stringMatching(/^A long [^…]+$/),
			expect.stringMatching(/.+…$/),
			'First',
			'Second',
			'A',
			'B',
			'C',
			'X…',
		]);
	},
);

testEngines(
	'$name preserves hard breaks when the marker cannot fit or follows a blank line',
	async ({ engine }) => {
		const renderer = new engine.Renderer({ fontSize: 10, lineHeight: 1.4 });
		const blank = new Text('One\n\nThree', { width: 70, lineClamp: 2 });
		const narrow = new Text('A\nB\nC', { width: 8, lineClamp: 2 });
		const wrapped = new Text('A B C', { width: 8, lineClamp: 2 });
		for (const node of [blank, narrow, wrapped])
			expect((await renderer.measure(node)).height).toBeCloseTo(28, 2);
		renderer
			.add(blank)
			.add(narrow)
			.add(new Text('A\nB\nC', { width: 15, lineClamp: 2 }))
			.add(wrapped);
		const { text, items } = await firstPage(
			new Uint8Array(await renderPdf(renderer)),
		);
		expect(text).toEqual(['One', '…', 'A', 'A', '…', 'A']);
		const visible = items.filter((i) => i.str.trim());
		expect(visible[0].transform[5] - visible[1].transform[5]).toBeCloseTo(
			14,
			2,
		);
	},
);

testEngines(
	'$name preserves earlier soft breaks and fills clipped lines',
	async ({ engine }) => {
		const renderer = new engine.Renderer({ fontSize: 10 });
		renderer
			.add(new Text('Hi chocolate cake', { width: 42, lineClamp: 2 }))
			.add(
				new Text('Hi chocolate cake', {
					width: 42,
					lineClamp: 1,
					textOverflow: 'clip',
				}),
			);
		const { text } = await firstPage(new Uint8Array(await renderPdf(renderer)));
		expect(text).toEqual(['Hi', 'chocol…', 'Hi chocol']);
	},
);

testEngines(
	'$name keeps tracking during emergency wraps and bounds oversized glyphs',
	async ({ engine }) => {
		const renderer = new engine.Renderer({ fontSize: 10 });
		renderer
			.add(
				new Text('W'.repeat(14), { width: 42, letterSpacing: 2, lineClamp: 2 }),
			)
			.add(
				new Text('Hi chocolate cake', {
					width: 42,
					letterSpacing: 1,
					textOverflow: 'ellipsis',
				}),
			)
			.add(new Text('W', { width: 5, letterSpacing: 1, lineClamp: 1 }));
		const { items } = await firstPage(
			new Uint8Array(await renderPdf(renderer)),
		);
		const lines = new Map<number, string>();
		for (const item of items) {
			if (!item.str.trim()) continue;
			const y = item.transform[5];
			lines.set(y, (lines.get(y) ?? '') + item.str.replaceAll(' ', ''));
			expect(item.transform[4] + item.width).toBeLessThanOrEqual(36 + 42.01);
		}
		const rows = [...lines.values()];
		expect(rows.slice(0, 2)).toEqual(['WWWW', 'WWW…']);
		expect(items.find((item) => item.str.includes('W'))?.width).toBeCloseTo(
			37.44,
			2,
		);
		expect(rows.slice(2).join('')).toBe('Hichocolatecake');
		const failure = await new engine.Renderer({ fontSize: 10 })
			.add(new Text('W', { width: 5, letterSpacing: 1 }))
			.toUint8Array();
		expect(failure.diagnostics.errors[0]?.code).toBe('horizontal-overflow');
	},
);

it('jsPDF uses painted Helvetica advances for aligned and tracked truncation', async () => {
	for (const width of [65, 70]) {
		const renderer = new JsPdfRenderer({ fontSize: 10 });
		renderer.add(
			new Text('AV'.repeat(20), {
				fontFamily: 'Helvetica',
				width,
				letterSpacing: 0.5,
				textOverflow: 'ellipsis',
				...(width === 65
					? { whiteSpace: 'nowrap' }
					: { textAlign: 'right', lineClamp: 1 }),
			}),
		);
		const { items, text } = await firstPage(
			new Uint8Array(await renderPdf(renderer)),
		);
		expect(text.join('')).toMatch(/…$/);
		const right = Math.max(...items.map((i) => i.transform[4] + i.width));
		expect(right).toBeLessThanOrEqual(36 + width + 0.01);
		if (width === 70) expect(right).toBeCloseTo(36 + width, 2);
	}
});

testEngines(
	'$name fills the last visible line up to the next hard break',
	async ({ engine }) => {
		const renderer = new engine.Renderer({ fontSize: 10, lineHeight: 1.4 });
		const title = 'Hi chocolate cake';
		const width = 42;
		renderer.add(new Text(title, { width, lineClamp: 1 }));
		renderer.add(
			new Text(`Top\n${title}`, {
				width,
				height: 28,
				textOverflow: 'ellipsis',
			}),
		);
		renderer.add(new Text('Hi\nchocolate', { width, lineClamp: 1 }));
		renderer.add(
			new Text('Hi\nchocolate', { width, lineClamp: 1, textOverflow: 'clip' }),
		);
		renderer.add(new Text(title, { width: 10, lineClamp: 1 }));
		renderer.add(new Text(title, { width: 6, lineClamp: 1 }));
		const { text, items } = await firstPage(
			new Uint8Array(await renderPdf(renderer)),
		);
		expect(text).toEqual(['Hi choc…', 'Top', 'Hi choc…', 'Hi…', 'Hi', '…']);
		expect(
			items.find((item) => item.str === 'Hi choc…')?.width,
		).toBeLessThanOrEqual(width);
		expect(
			(await renderer.measure(new Text('Hi choco…'))).width,
		).toBeGreaterThan(width);
	},
);

testEngines(
	'$name limits wrapped lines without reserving space for short text',
	async ({ engine }) => {
		const renderer = new engine.Renderer({ fontSize: 10, lineHeight: 1.5 });
		const settings = {
			width: 80,
			lineClamp: 2,
		} as const;
		const long = new Text(
			'A simple sentence with enough words to cover several lines.',
			settings,
		);
		expect((await renderer.measure(long)).height).toBeCloseTo(30, 2);
		expect(
			(await renderer.measure(new Text('Short', settings))).height,
		).toBeCloseTo(15, 2);
		renderer.add(long);
		renderer.add(new Text('One\nTwo\nThree', { lineClamp: 2 }));
		renderer.add(
			new Text('One\nTwo', { ...settings, lineClamp: 1, height: 50 }),
		);
		renderer.add(new Text('Short', settings));
		const { text, items } = await firstPage(
			new Uint8Array(await renderPdf(renderer)),
		);
		expect(text).toEqual([
			expect.stringMatching(/^A simple/),
			expect.stringMatching(/…$/),
			'One',
			'Two…',
			'One…',
			'Short',
		]);
		for (const item of items) expect(item.width).toBeLessThanOrEqual(80.01);
	},
);

testEngines(
	'$name keeps explicit breaks in nowrap and only truncates on request',
	async ({ engine }) => {
		const settings = { width: 70, whiteSpace: 'nowrap', fontSize: 12 } as const;
		const label = 'A very long product name';
		const failure = await new engine.Renderer()
			.add(new Text(label, settings))
			.toUint8Array();
		expect(failure.diagnostics.errors[0]?.code).toBe('horizontal-overflow');
		const renderer = new engine.Renderer();
		renderer.add(
			new Text(`${label}\nOK`, { ...settings, textOverflow: 'ellipsis' }),
		);
		renderer.add(new Text(label, { ...settings, textOverflow: 'clip' }));
		const { text } = await firstPage(new Uint8Array(await renderPdf(renderer)));
		expect(text).toEqual([
			expect.stringMatching(/^A very.*…$/),
			'OK',
			expect.stringMatching(/^A very[^…]+$/),
		]);
	},
);

testEngines(
	'$name measures and paints transformed text with tracking only between letters',
	async ({ engine }) => {
		const renderer = new engine.Renderer();
		const plain = new Text('ABC');
		const tracked = new Text('abc', {
			letterSpacing: '2px',
			textTransform: 'uppercase',
		});
		const width = (await renderer.measure(plain)).width;
		expect((await renderer.measure(tracked)).width).toBeCloseTo(width + 3, 2);
		expect(
			(await renderer.measure(new Text('ABC', { letterSpacing: -1 }))).width,
		).toBeCloseTo(width - 2, 2);
		renderer
			.add(tracked)
			.add(plain)
			.add(new Text('a new DAY', { textTransform: 'capitalize' }))
			.add(new Text('MIXED', { textTransform: 'lowercase' }));
		const { items, text } = await firstPage(
			new Uint8Array(await renderPdf(renderer)),
		);
		expect(text.map((s) => s.replaceAll(' ', ''))).toEqual([
			'ABC',
			'ABC',
			'ANewDAY',
			'mixed',
		]);
		const visible = items.filter((i) => i.str.trim());
		expect(visible[0].width - visible[1].width).toBeCloseTo(3, 2);
	},
);
