import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { expect, it, vi } from 'vitest';
import {
	Cell,
	Column,
	Delta,
	Image,
	OrderedList,
	Paragraph,
	type RichText,
	Table,
	Text,
	UnorderedList,
} from '../../index.ts';
import * as jspdf from '../../jspdf.ts';
import { Renderer as JsPdfRenderer } from '../../jspdf.ts';
import { typstFontFaces } from '../../shared/font-assets.ts';
import * as typst from '../../typst.ts';
import { Renderer } from '../../typst.ts';
import {
	createTypstRenderer,
	deltaToTypst,
	renderTypst,
} from '../../typst-util.ts';
import { extractPdfSnapshot } from '../regression/extract-pdf-snapshot.ts';
import { renderPdf } from '../render-pdf.ts';

import { firstPage, testEngines } from './helpers.ts';

it('jsPDF registers only the faces used for measurement, styled cells and headings', async () => {
	const renderer = new jspdf.Renderer();
	await renderer.measure(new Text('One'));
	expect(renderer.doc.getFontList()['Source Sans 3']).toEqual(['normal']);
	renderer.add(
		new Table([new Cell([{ text: 'Slanted', fontStyle: 'italic' }])], {
			gridTemplateColumns: [140],
		}),
		new Delta([
			{ insert: 'Title' },
			{ insert: '\n', attributes: { header: 1 } },
		]),
	);
	const page = await firstPage(new Uint8Array(await renderPdf(renderer)));
	expect(page.text).toEqual(['Slanted', 'Title']);
	expect(renderer.doc.getFontList()['Source Sans 3'].sort()).toEqual([
		'bold',
		'italic',
		'normal',
	]);
});

it('Typst loads the italic face only when a later footer needs it', async () => {
	const renderer = new typst.Renderer({
		wasmUrl: new URL('../../typst/wasm/pkg/compiler_bg.wasm', import.meta.url),
	});
	const italic = vi.spyOn(typstFontFaces['latin-greek'], 'italic');
	try {
		const text = new Text('Body');
		await renderer.measure(text);
		renderer.add(text);
		await renderPdf(renderer);
		expect(italic).not.toHaveBeenCalled();
		renderer.setFooter(() => new Text('Footer', { fontStyle: 'italic' }), {
			height: 30,
		});
		const page = await firstPage(new Uint8Array(await renderPdf(renderer)));
		expect(italic).toHaveBeenCalledOnce();
		const body = page.items.find((item) => item.str === 'Body');
		const footer = page.items.find((item) => item.str === 'Footer');
		assert(body && footer);
		expect(footer.fontName).not.toBe(body.fontName);
	} finally {
		italic.mockRestore();
	}
});

testEngines('$name renders without bundled fonts', async ({ engine }) => {
	const renderer = new engine.Renderer({ fontPreset: 'none' });
	await renderer.addFont(
		new URL('../fixtures/DejaVuSans.ttf', import.meta.url).href,
	);
	await renderer.addFont(
		new URL('../fixtures/DejaVuSerif-Bold.ttf', import.meta.url).href,
	);
	const text = new Text('Report');
	expect((await renderer.measure(text)).height).toBeGreaterThan(0);
	renderer.add(
		text,
		new Paragraph([{ text: 'Bold', fontWeight: 'bold' }]),
		new OrderedList(['First', new UnorderedList(['Nested'])]),
		new Delta([{ insert: 'Delta' }]),
		new Table([new Cell('Cell')], { gridTemplateColumns: [120] }),
	);
	const { pdf, diagnostics } = await renderer.toUint8Array();
	expect(diagnostics).toEqual({ errors: [], warnings: [] });
	assert(pdf);
	expect((await firstPage(pdf)).text.join(' ')).toMatch(
		/Report.*Bold.*First.*Nested.*Delta.*Cell/,
	);
});

testEngines(
	'$name requires an unambiguous face only for text with fontPreset none',
	async ({ engine }) => {
		const options = { fontPreset: 'none' } as const;
		const images = new engine.Renderer(options);
		images.add(
			new Image(new URL('../../images/logo.png', import.meta.url).href, {
				width: 64,
				height: 'auto',
			}),
		);
		await renderPdf(images);
		const empty = new engine.Renderer(options);
		await expect(empty.measure(new Text('No face'))).rejects.toThrow(/addFont/);
		empty.add(new Text('No face'));
		expect(await empty.toUint8Array()).toMatchObject({
			pdf: null,
			diagnostics: { errors: [{ code: 'missing-font-family' }] },
		});
		const supplied = Uint8Array.fromBase64(
			(await import('../../fonts/normal.ts')).default,
		);
		const regular = new engine.Renderer(options);
		await regular.addFont(supplied, { fontFamily: 'Source Sans 3' });
		regular.add(new Text('Regular', { fontFamily: 'Source Sans 3' }));
		expect((await regular.toUint8Array()).diagnostics).toEqual({
			errors: [],
			warnings: [],
		});
		const missing = new engine.Renderer(options);
		await missing.addFont(supplied, { fontFamily: 'Source Sans 3' });
		missing.add(
			new Paragraph([{ text: 'Missing', fontWeight: 'bold' }], {
				fontFamily: 'Source Sans 3',
			}),
		);
		expect(await missing.toUint8Array()).toMatchObject({
			pdf: null,
			diagnostics: {
				errors: [
					{
						code: 'missing-font-family',
						message: expect.stringMatching(/bold/),
					},
				],
			},
		});
		const ambiguous = new engine.Renderer(options);
		await ambiguous.addFont(supplied);
		await ambiguous.addFont(
			new URL('../fixtures/DejaVuSans.ttf', import.meta.url).href,
			{ fontFamily: 'Brand' },
		);
		await ambiguous.measure(new Paragraph('OK', { fontFamily: 'Brand' }));
		ambiguous.add(
			new Table([new Cell('Ambiguous')], { gridTemplateColumns: [120] }),
		);
		expect(await ambiguous.toUint8Array()).toMatchObject({
			pdf: null,
			diagnostics: { errors: [{ code: 'ambiguous-font-family' }] },
		});
	},
);

it('jsPDF allows explicit standard fonts without a bundled fallback', async () => {
	const renderer = new jspdf.Renderer({ fontPreset: 'none' });
	renderer.add(
		new Text('Standard', { fontFamily: 'Helvetica' }),
		new Paragraph('Missing Ж', { fontFamily: 'helvetica' }),
	);
	const { pdf, diagnostics } = await renderer.toUint8Array();
	expect(diagnostics.warnings).toMatchObject([{ code: 'missing-glyph' }]);
	assert(pdf);
	expect(renderer.doc.getFontList()).not.toHaveProperty('Source Sans 3');
	const raw = Buffer.from(pdf).toString('latin1');
	expect(raw.match(/\/BaseFont \/\S+/g)).toEqual(['/BaseFont /Helvetica']);
	expect(raw).not.toContain('/FontFile');
});

it.each(['jsPDF', 'Typst'])(
	'renders only the selected bundled font coverage in %s',
	async (engine) => {
		const ops = [{ insert: 'München ✓\nПривет\nἙλλάς\n' }];
		for (const fontPreset of ['full', undefined, 'latin-cyrillic'] as const) {
			let data: ArrayBuffer;
			if (engine === 'jsPDF') {
				const renderer = new jspdf.Renderer({ fontPreset });
				renderer.add(new Delta(ops));
				data = await renderPdf(renderer);
			} else {
				const renderer = new typst.Renderer({ fontPreset });
				renderer.add(new Delta(ops));
				data = await renderPdf(renderer);
			}
			const { text } = await firstPage(new Uint8Array(data));
			const rendered = text.join(' ');
			expect(rendered).toContain('München ✓');
			expect(rendered.includes('Привет')).toBe(fontPreset !== undefined);
			expect(rendered.includes('Ἑλλάς')).toBe(fontPreset === 'full');
		}
	},
);

it('selects bundled Cyrillic coverage in handwritten Typst', async () => {
	const render = await createTypstRenderer({ fontPreset: 'latin-cyrillic' });
	const { text } = await firstPage(
		await render('#set text(font: "Source Sans 3", fallback: false)\nПривет'),
	);
	expect(text).toEqual(['Привет']);
});

it('keeps the ink of an uppercase umlaut inside a zero-margin Typst page', async () => {
	const fontSize = 16;
	const renderer = new Renderer();
	renderer.add(new Text('Ä', { fontSize, fontWeight: 'bold' }));
	const ops = [{ insert: 'Ä', attributes: { bold: true } }, { insert: '\n' }];
	const deltaRenderer = new Renderer();
	deltaRenderer.add(new Delta(ops, { fontSize }));
	const page = '#set page(paper: "a4", margin: 0pt)\n';
	const text = '#set text(font: "Source Sans 3", size: 16pt, weight: "bold")\n';
	const baseline = async (data: Uint8Array) => {
		const { items } = await firstPage(data);
		const umlaut = items.find((item) => item.str === 'Ä');
		if (!umlaut) throw new Error('Expected Ä in rendered PDF');
		return umlaut.transform[5];
	};
	// Glyph bounds put the top of the dots exactly at the page edge.
	const justFits = await baseline(
		await renderTypst(`${page}${text}#set text(top-edge: "bounds")\nÄ`),
	);
	const nativeDefault = await baseline(await renderTypst(`${page}${text}Ä`));
	expect(nativeDefault).toBeGreaterThan(justFits + 2);
	for (const data of [
		await renderPdf(renderer),
		await renderPdf(deltaRenderer),
		await renderTypst(page + deltaToTypst(ops, { fontSize })),
	]) {
		expect(await baseline(new Uint8Array(data))).toBeLessThan(justFits - 1);
	}
});

it('rejects variable fonts in jsPDF before registering any face', async () => {
	const renderer = new JsPdfRenderer();
	const variable = (await import('../../fonts/variable.ts')).default;
	const bytes = Uint8Array.fromBase64(variable);
	const padded = new Uint8Array(bytes.length + 7);
	padded.set(bytes, 7);
	await expect(renderer.addFont(padded.subarray(7))).rejects.toThrow(
		/jsPDF.*variable fonts.*static/i,
	);
	await expect(
		renderer.addFont(`data:font/ttf;base64,${variable}`, {
			fontFamily: 'Report',
		}),
	).rejects.toThrow(/variable fonts/i);
	expect(renderer.doc.getFontList()).not.toHaveProperty('Report');
});

it('accepts variable fonts in Typst only without face overrides', async () => {
	const renderer = new typst.Renderer();
	const name = 'Source Sans 3';
	const bytes = Uint8Array.fromBase64(
		(await import('../../fonts/variable-italic.ts')).default,
	);
	for (const options of [
		{ fontWeight: 'normal' },
		{ fontStyle: 'italic' },
	] as const) {
		// @ts-expect-error JavaScript callers get a runtime error too.
		await expect(renderer.addFont(bytes, options)).rejects.toThrow(
			/fontWeight and fontStyle on the text/i,
		);
	}
	await renderer.addFont(bytes, { fontFamily: 'Report' });
	expect(
		renderer.fontFamily('Report', { fontStyle: 'italic', fontWeight: 'bold' }),
	).toBe(name);
	renderer.add(
		new Text('Variable', {
			fontFamily: 'Report',
			fontStyle: 'italic',
		}),
	);
	expect(
		(await firstPage(new Uint8Array(await renderPdf(renderer)))).text,
	).toEqual(['Variable']);
});

it('Typst prioritizes a supplied Source Sans 3 face via addFont', async () => {
	// Only the supplied regular font covers Ж. The bundled variable font also covers M.
	const bytes = Uint8Array.fromBase64(
		(await import('../../fonts/normal-latin-cyrillic.ts')).default,
	);
	const renderer = new typst.Renderer();
	await renderer.addFont(bytes);
	const options = { fontFamily: 'Source Sans 3' };
	renderer.add(new Text('MЖ', options));
	renderer.add(
		new Paragraph([{ text: 'MЖ' }, { text: 'M', fontWeight: 'bold' }], options),
	);
	for (let i = 0; i < 2; i++) {
		const { pdf, diagnostics } = await renderer.toArrayBuffer();
		assert(pdf);
		expect(diagnostics.warnings).toEqual([
			{
				code: 'fallback-font-overridden',
				message: expect.stringMatching(/Source Sans 3.*normal/),
			},
		]);
		const { items } = await firstPage(new Uint8Array(pdf));
		const glyphs = items.flatMap((item) =>
			Array.from(item.str, (char) => ({ char, font: item.fontName })),
		);
		expect(glyphs.map((g) => g.char).join('')).toBe('MЖMЖM');
		for (const glyph of glyphs.slice(0, 4))
			expect(glyph.font).toBe(glyphs[1].font);
		expect(glyphs[4].font).not.toBe(glyphs[1].font);
	}
});

testEngines(
	'$name gives an explicit Source Sans 3 alias priority only for the registered face',
	async ({ engine }) => {
		const renderer = new engine.Renderer({ fontSize: 20, lineHeight: 2 });
		const options = { fontFamily: 'Source Sans 3' };
		await renderer.addFont(
			new URL('../fixtures/DejaVuSans.ttf', import.meta.url).href,
			options,
		);
		renderer.add(new Text('M\nM', options));
		renderer.add(new Text('M\nM', { ...options, fontWeight: 'bold' }));
		const { pdf, diagnostics } = await renderer.toArrayBuffer();
		assert(pdf);
		expect(diagnostics.warnings.map((w) => w.code)).toEqual([
			'fallback-font-overridden',
		]);
		const { items } = await firstPage(new Uint8Array(pdf));
		const words = items.filter((item) => item.str === 'M');
		expect(words).toHaveLength(4);
		expect(words[0].width).toBeCloseTo(17.26, 1);
		expect(words[2].width).toBeCloseTo(15.24, 1);
		for (const i of [0, 2])
			expect(words[i].transform[5] - words[i + 1].transform[5]).toBeCloseTo(
				40,
				2,
			);
	},
);

it('registers separate font faces from bytes and an explicit URL', async () => {
	const renderer = new JsPdfRenderer();
	const regular = (await import('../../fonts/normal.ts')).default;
	const bold = (await import('../../fonts/bold.ts')).default;
	await renderer.addFont(Uint8Array.fromBase64(regular), {
		fontFamily: 'Report',
	});
	await renderer.addFont(`data:font/ttf;base64,${bold}`, {
		fontFamily: 'Report',
	});
	expect(renderer.doc.getFontList().Report).toEqual(['normal', 'bold']);
	renderer.add(
		new Text('Custom face', {
			fontFamily: 'Report',
			fontWeight: 'bold',
		}),
	);
	const snapshot = await extractPdfSnapshot(await renderPdf(renderer));
	expect(snapshot.pages[0].items[0].text).toBe('Custom face');
});

testEngines(
	'$name selects four different families in one RichText without fontFamily',
	async ({ engine }) => {
		const faces = [
			'CaveatBrush-Regular',
			'DejaVuSansMono-Oblique',
			'DejaVuSerif-Bold',
			'DejaVuSans-BoldOblique',
		] as const;
		const runs = [
			{ text: 'Normal ' },
			{ text: 'Italic ', fontStyle: 'italic' },
			{ text: 'Bold ', fontWeight: 'bold' },
			{ text: 'Bold Italic', fontWeight: 'bold', fontStyle: 'italic' },
		] satisfies RichText;
		const files = faces.map(
			(file) => new URL(`../fixtures/${file}.ttf`, import.meta.url).href,
		);
		const renderer = new engine.Renderer({ fontSize: 24 });
		// Register out of order so insertion order cannot stand in for face matching.
		for (const index of [2, 0, 3, 1]) await renderer.addFont(files[index]);
		renderer.add(new Paragraph(runs));
		const task = getDocument({
			data: new Uint8Array(await renderPdf(renderer)),
			fontExtraProperties: true,
		});
		try {
			const page = await (await task.promise).getPage(1);
			await page.getOperatorList();
			const { items } = await page.getTextContent();
			const words = items
				.filter((item) => 'str' in item)
				.filter((item) => item.str.trim());
			expect(words.map((item) => item.str.trim())).toEqual(
				runs.map((run) => run.text.trim()),
			);
			for (const [i, word] of words.entries()) {
				const font = page.commonObjs.get(word.fontName).name;
				expect(font.replace(/^[A-Z]{6}\+/, '')).toBe(faces[i]);
				const single = new engine.Renderer({ fontSize: 24 });
				await single.addFont(files[i]);
				single.add(new Text(runs[i].text.trim(), runs[i]));
				const reference = await firstPage(
					new Uint8Array(await renderPdf(single)),
				);
				expect(word.width).toBeCloseTo(reference.items[0].width, 3);
			}
		} finally {
			await task.destroy();
		}
	},
);

testEngines(
	'$name warns once per ambiguous face and still renders the bundled default',
	async ({ engine }) => {
		const renderer = new engine.Renderer({ fontSize: 20 });
		await renderer.addFont(
			new URL('../fixtures/CaveatBrush-Regular.ttf', import.meta.url).href,
		);
		await renderer.addFont(
			await readFile(new URL('../fixtures/DejaVuSans.ttf', import.meta.url)),
			{ fontFamily: 'Brand' },
		);
		renderer.add(new Text('M'));
		renderer.add(new Paragraph('M'));
		renderer.add(new Text('M', { fontFamily: 'Brand' }));
		renderer.add(new Delta([{ insert: 'M' }], { fontFamily: 'Brand' }));
		const { pdf, diagnostics } = await renderer.toArrayBuffer();
		expect(diagnostics.errors).toEqual([]);
		expect(diagnostics.warnings).toEqual([
			{
				code: 'ambiguous-font-family',
				message: expect.stringMatching(
					/normal.*normal.*Caveat Brush.*Brand.*Source Sans 3.*fontFamily/,
				),
			},
		]);
		assert(pdf);
		const { items } = await firstPage(new Uint8Array(pdf));
		const glyphs = items.filter((item) => item.str.trim());
		expect(glyphs[0].width).toBeLessThan(16);
		expect(glyphs[1].fontName).toBe(glyphs[0].fontName);
		expect(glyphs[2].width).toBeCloseTo(17.26, 1);
		expect(glyphs[3].fontName).toBe(glyphs[2].fontName);
	},
);

testEngines(
	'$name selects Source Sans 3 explicitly without warning about unused ambiguous faces',
	async ({ engine }) => {
		const reference = new engine.Renderer();
		reference.add(new Text('Measure'));
		const expected = await firstPage(
			new Uint8Array(await renderPdf(reference)),
		);
		const renderer = new engine.Renderer();
		for (const file of ['DejaVuSans', 'CaveatBrush-Regular']) {
			await renderer.addFont(
				new URL(`../fixtures/${file}.ttf`, import.meta.url).href,
			);
		}
		const options = { fontFamily: 'Source Sans 3' };
		renderer.add(new Text('Measure', options));
		renderer.add(new Paragraph('Measure', options));
		const { pdf, diagnostics } = await renderer.toArrayBuffer();
		expect(diagnostics).toEqual({ errors: [], warnings: [] });
		assert(pdf);
		const { items } = await firstPage(new Uint8Array(pdf));
		const words = items.filter((item) => item.str === 'Measure');
		expect(words).toHaveLength(2);
		for (const word of words)
			expect(word.width).toBeCloseTo(expected.items[0].width, 3);
	},
);

testEngines(
	'$name rejects missing explicit families before rendering and identifies the affected nodes',
	async ({ engine }) => {
		const renderer = new engine.Renderer();
		await renderer.addFont(
			new URL('../fixtures/DejaVuSans.ttf', import.meta.url).href,
		);
		renderer.add(new Text('Measure', { fontFamily: 'Absent' }));
		renderer.add(new Paragraph('Measure', { fontFamily: 'Typo' }));
		renderer.add(
			new Delta([{ insert: 'Measure' }], {
				fallbackFont: 'Missing fallback',
			}),
		);
		renderer.add(new Text('Measure', { fontFamily: 'Source Sans 3' }));
		renderer.add(new Text('Measure', { fontFamily: 'DejaVu Sans' }));
		const { pdf, diagnostics } = await renderer.toArrayBuffer();
		expect(pdf).toBeNull();
		expect(diagnostics.warnings).toEqual([]);
		expect(diagnostics.errors).toEqual(
			['Absent', 'Typo', 'Missing fallback'].map((family, i) => ({
				code: 'missing-font-family',
				path: `body[${i}]`,
				message: expect.stringContaining(family),
			})),
		);
	},
);

it('directs JavaScript callers to addFont for the Typst node renderer', () => {
	// @ts-expect-error Legacy constructor option.
	expect(() => new typst.Renderer({ fonts: [] })).toThrow('addFont');
});

it('recognizes an embedded Typst family before the first render', async () => {
	const renderer = new typst.Renderer();
	await renderer.addFont(
		new URL('../fixtures/DejaVuSans.ttf', import.meta.url).href,
	);
	const text = new Text('Measure', { fontFamily: 'dejavu sans' });
	const before = await renderer.measure(text);
	renderer.add(text);
	renderer.add(new Text('Measure'));
	const { pdf, diagnostics } = await renderer.toArrayBuffer();
	assert(pdf);
	expect(diagnostics.warnings).toEqual([]);
	const { items } = await firstPage(new Uint8Array(pdf));
	const words = items.filter((item) => item.str === 'Measure');
	expect(words[0].fontName).toBe(words[1].fontName);
	expect(await renderer.measure(text)).toEqual(before);
});

testEngines(
	'$name keeps measurement warnings out of completed and ongoing renders',
	async ({ engine }) => {
		const renderer = new engine.Renderer();
		for (const file of ['DejaVuSans', 'CaveatBrush-Regular']) {
			await renderer.addFont(
				new URL(`../fixtures/${file}.ttf`, import.meta.url).href,
			);
		}
		const probe = new Column([
			new Text('Ambiguous'),
			new Paragraph('Ambiguous'),
			new Table([new Cell('Ambiguous')], { gridTemplateColumns: [90] }),
			new Column(),
		]);
		renderer.add(new Text('Explicit', { fontFamily: 'Source Sans 3' }));
		const first = await renderer.toArrayBuffer();
		assert(first.pdf);
		await renderer.measure(probe);
		expect(first.diagnostics.warnings).toEqual([]);
		renderer.addPage(async () => {
			await renderer.measure(probe);
			return new Text('Explicit', { fontFamily: 'Source Sans 3' });
		});
		const next = await renderer.toArrayBuffer();
		assert(next.pdf);
		expect(next.diagnostics.warnings).toEqual([]);
		const rendered = await renderer.add(probe).toArrayBuffer();
		assert(rendered.pdf);
		expect(rendered.diagnostics.warnings.map(({ code }) => code)).toContain(
			'ambiguous-font-family',
		);
	},
);

it('accepts built-in jsPDF fonts without a missing family error', async () => {
	const renderer = new JsPdfRenderer();
	renderer.add(new Text('Hello', { fontFamily: 'Helvetica' }));
	const { pdf, diagnostics } = await renderer.toArrayBuffer();
	assert(pdf);
	expect(diagnostics.warnings).toEqual([]);
});
