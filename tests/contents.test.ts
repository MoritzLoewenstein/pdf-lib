import assert from 'node:assert/strict';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { expect, it } from 'vitest';
import {
	Cell,
	Column,
	Delta,
	Grid,
	H1,
	H2,
	H3,
	Link,
	PageBreak,
	Paragraph,
	Ref,
	type RenderResult,
	Row,
	TableOfContents,
	Text,
} from '../index.ts';
import * as jspdf from '../jspdf.ts';
import { pageLabel } from '../shared/contents.ts';
import * as typst from '../typst.ts';
import { extractPdfSnapshot } from './regression/extract-pdf-snapshot.ts';

async function read({ pdf, diagnostics }: RenderResult) {
	assert(pdf, JSON.stringify(diagnostics.errors));
	const task = getDocument({ data: new Uint8Array(pdf) });
	try {
		const document = await task.promise;
		const pages = [];
		for (let i = 1; i <= document.numPages; i++) {
			const page = await document.getPage(i);
			const text = (await page.getTextContent()).items.flatMap((item) =>
				'str' in item && item.str.trim() ? [item.str.trim()] : [],
			);
			const links = [];
			for (const { dest, url } of await page.getAnnotations()) {
				if (url) links.push(url);
				else {
					const target =
						typeof dest === 'string'
							? await document.getDestination(dest)
							: dest;
					assert(target);
					links.push(1 + (await document.getPageIndex(target[0])));
				}
			}
			pages.push({ text, links, structure: await page.getStructTree() });
		}
		return pages;
	} finally {
		await task.destroy();
	}
}

it('Typst refreshes body links and footer references after pagination changes', async () => {
	const renderer = new typst.Renderer();
	renderer.setFooter(new Text(['Footer ', Ref.page(), '/', Ref.pages()]));
	renderer.add(
		new Text(['Go ', Ref.pageLink('#last')], { width: 100 }),
		new PageBreak(),
		new Text('End', { id: 'last' }),
	);
	const first = await renderer.toArrayBuffer();
	expect(first.metrics.typstCompilerCalls).toBe(1);
	expect((await read(first))[0]).toMatchObject({
		text: ['Go', '2', 'Footer 1/2'],
		links: [2],
	});
	renderer.add(new PageBreak(), new Text('Appendix'));
	const repeat = await renderer.toArrayBuffer();
	expect(repeat.metrics.typstCompilerCalls).toBe(1);
	expect((await read(repeat))[0]).toMatchObject({
		text: ['Go', '2', 'Footer 1/3'],
		links: [2],
	});
});

it('Typst keeps nested grid links and their resolved labels after measuring cells', async () => {
	const href = '#last';
	const inner = new Grid(
		[
			new Cell(new Link('Chapter', { href, paddingLeft: 8 })),
			new Cell(
				new Text(['p. ', Ref.pageLink(href)], {
					width: '100%',
					textAlign: 'right',
				}),
			),
		],
		{ gridTemplateColumns: ['1fr', 60] },
	);
	const renderer = new typst.Renderer({ lang: 'en' }).add(
		new Grid([new Cell(inner)], { gridTemplateColumns: ['1fr'] }),
		new PageBreak(),
		new Text('End', { id: 'last' }),
	);
	const [first] = await read(await renderer.toArrayBuffer());
	expect(first.text.join(' ')).toBe('Chapter p. 2');
	expect(first.links).toEqual([2, 2]);
});

it('Typst pads destination pages without a separate pagination query', async () => {
	const renderer = new typst.Renderer().add(
		new Text([Ref.page('#next'), '/', Ref.pageLink('#next')]),
		new PageBreak(),
		new Text('Next', { id: 'next' }),
	);
	for (let i = 2; i < 10; i++) renderer.add(new PageBreak(), new Text('Body'));
	const result = await renderer.toArrayBuffer();
	const [first] = await read(result);
	expect(first.text.join('')).toBe('02/02');
	expect(first.links).toEqual([2]);
	expect(result.metrics.typstCompilerCalls).toBe(1);
});

for (const [backend, engine] of [
	['jsPDF', jspdf],
	['Typst', typst],
] as const) {
	it(`${backend} keeps contents borders and padding independent`, async () => {
		const renderer = new engine.Renderer({ margin: 10 });
		renderer.add(
			new TableOfContents([{ title: 'Padded', href: '#intro' }], {
				cell: { padding: 3 },
			}),
			new TableOfContents([{ title: 'Bordered', href: '#intro' }], {
				cell: { borderWidth: '2pt' },
			}),
			new Text('Intro', { id: 'intro' }),
		);
		const result = await renderer.toArrayBuffer();
		assert(result.pdf, JSON.stringify(result.diagnostics.errors));
		const { items } = (await extractPdfSnapshot(result.pdf)).pages[0];
		expect(items.find((item) => item.text === 'Padded')?.x).toBeCloseTo(13, 1);
		expect(items.find((item) => item.text === 'Bordered')?.x).toBeCloseTo(
			12,
			1,
		);
	});

	it(`${backend} accepts standalone references with Text settings`, async () => {
		const renderer = new engine.Renderer();
		renderer.setHeader(new Text(Ref.page({ minDigits: 2 })));
		renderer.setFooter(new Text(Ref.pages()));
		renderer.add(
			new Text(Ref.titleLink('#intro'), { fontWeight: 'bold', width: 85 }),
			new Text(Ref.pageLink('#intro', { minDigits: 3 }), { width: 60 }),
			new PageBreak(),
			new H1('Introduction', { id: 'intro' }),
		);
		const [first, second] = await read(await renderer.toArrayBuffer());
		expect(first.text).toEqual(
			expect.arrayContaining(['01', 'Introduction', '002', '2']),
		);
		expect(first.links).toEqual([2, 2]);
		expect(second.text).toEqual(expect.arrayContaining(['02', '2']));
		expect(second.links).toEqual([]);
	});
	it(`${backend} measures forward titles once and links each wrapped line`, async () => {
		const title = 'Fields and forests near the river';
		const ref = Ref.titleLink('#intro');
		const settings = { width: 85, textAlign: 'right' } as const;
		const result = await new engine.Renderer()
			.add(
				new Text(['See ', ref, ' now'], settings),
				new Paragraph(
					[
						{ text: 'See ' },
						{ text: ref, fontWeight: 'bold' },
						{ text: ' now' },
					],
					settings,
				),
				new PageBreak(),
				new H1(title, { id: 'intro' }),
			)
			.toArrayBuffer();
		const [first] = await read(result);
		expect(result.metrics.renderPasses).toBe(1);
		expect(first.text.join('').replaceAll(' ', '')).toBe(
			`See${title}now`.replaceAll(' ', '').repeat(2),
		);
		expect(first.links).toEqual([2, 2, 2, 2, 2, 2]);
	});
	if (backend === 'jsPDF')
		it(`${backend} resolves a title from a page factory before measuring the reference`, async () => {
			let calls = 0;
			const renderer = new engine.Renderer().add(new Text(Ref.title('#intro')));
			renderer.addPage(() => {
				calls++;
				return new H1('Introduction', { id: 'intro' });
			});
			const [first] = await read(await renderer.toArrayBuffer());
			expect(first.text).toEqual(['Introduction']);
			expect(first.links).toEqual([]);
			expect(calls).toBe(1);
		});
	it(`${backend} keeps plain and linked references to the same heading independent`, async () => {
		const result = await new engine.Renderer()
			.add(
				new Text([Ref.title('#intro'), '/', Ref.titleLink('#intro')]),
				new Text(Ref.page('#intro', { minDigits: 3 }), { width: 60 }),
				new PageBreak(),
				new Paragraph([
					{ text: Ref.titleLink('#intro') },
					{ text: '/' },
					{ text: Ref.title('#intro') },
					{ text: '/' },
					{ text: Ref.page('#intro') },
				]),
				new PageBreak(),
				new H1('Intro', { id: 'intro' }),
			)
			.toArrayBuffer();
		const [first, second] = await read(result);
		expect(first.text.join('')).toBe('Intro/Intro003');
		expect(first.links).toEqual([3]);
		expect(second.text.join('')).toBe('Intro/Intro/3');
		expect(second.links).toEqual([3]);
	});
	it(`${backend} links inline titles and page numbers to their own destinations`, async () => {
		const renderer = new engine.Renderer();
		renderer.add(
			new Text(
				[
					'See ',
					Ref.titleLink('#chapter'),
					' p. ',
					Ref.pageLink('#chapter', { minDigits: 3 }),
					' or ',
					Ref.pageLink('#end'),
				],
				{ id: 'start', width: '100%' },
			),
		);
		renderer.addPage(new H1('Chapter', { id: 'chapter' }));
		renderer.addPage(
			new Paragraph(
				[
					{ text: Ref.titleLink('#chapter'), fontWeight: 'bold' },
					{ text: ' back to ' },
					{ text: Ref.pageLink('#start'), fontStyle: 'italic' },
				],
				{ id: 'end' },
			),
		);
		const pages = await read(await renderer.toArrayBuffer());
		expect(pages[0].text.join('').replaceAll(' ', '')).toBe(
			'SeeChapterp.002or3',
		);
		expect(pages[0].links.sort()).toEqual([2, 2, 3]);
		expect(pages[2].text.join('').replaceAll(' ', '')).toBe('Chapterbackto1');
		expect(pages[2].links.sort()).toEqual([1, 2]);
	});
	it(`${backend} rejects missing destinations and titles on non-headings`, async () => {
		for (const ref of [
			Ref.page('#missing'),
			Ref.pageLink('#missing'),
			Ref.title('#body'),
			Ref.titleLink('#body'),
		]) {
			const result = await new engine.Renderer()
				.add(new Text([ref]), new Text('Body', { id: 'body' }))
				.toArrayBuffer();
			expect(result.diagnostics.errors[0]?.code).toBe('invalid-reference');
		}
	});
	it(`${backend} links every title and number across multiple contents pages`, async () => {
		const renderer = new engine.Renderer({
			size: [310, 240],
			margin: 20,
			...(backend === 'Typst' && {
				pdfStandard: 'ua-1' as const,
				lang: 'en',
				title: 'Report',
			}),
		});
		renderer.setHeader(
			new Text(['Page ', Ref.page({ minDigits: 1 }), '/', Ref.pages()]),
		);
		renderer.add(new H1('Contents', { id: null }), new TableOfContents());
		const chapters = Array.from({ length: 15 }, (_, i) => `Chapter ${i + 1}`);
		for (const title of chapters) renderer.add(new PageBreak(), new H1(title));
		const pages = await read(await renderer.toArrayBuffer());
		const count = pages.length - chapters.length;
		expect(count).toBeGreaterThan(1);
		const contents = pages.slice(0, count);
		if (backend === 'Typst') {
			for (const page of contents) {
				const tree = JSON.stringify(page.structure);
				expect(tree).toContain('"role":"TOC"');
				expect(tree.match(/"role":"TOCI"/g)).toHaveLength(
					page.links.length / 2,
				);
				expect(tree.match(/"role":"Link"/g)).toHaveLength(page.links.length);
			}
		}
		const text = contents.flatMap((page) => page.text);
		expect(text.filter((s) => s.startsWith('Chapter'))).toEqual(chapters);
		const targets = chapters.map((title, i) => {
			const index = count + i;
			expect(pages[index].text).toContain(title);
			return index + 1;
		});
		expect(text.filter((s) => /^\d+$/.test(s)).map(Number)).toEqual(targets);
		expect(contents.flatMap((page) => page.links)).toEqual(
			targets.flatMap((n) => [n, n]),
		);
		expect(pages[0].text).toContain(`Page 1/${pages.length}`);
	});

	if (backend === 'jsPDF') {
		it(`${backend} lets a custom contents grid filter all heading levels`, async () => {
			const renderer = new engine.Renderer();
			renderer.add(
				new H1('Before'),
				new TableOfContents(
					({ entries }) =>
						new Grid(
							entries
								.filter(({ level }) => level !== 3)
								.map(
									({ title, href, level }) =>
										new Cell(
											new Link(
												({ pageNumber }) =>
													`${level}: ${title} on ${pageNumber}`,
												{ href, width: '100%' },
											),
										),
								),
							{ id: 'contents', gridTemplateColumns: ['1fr'], rowGap: 8 },
						),
				),
				new PageBreak(),
				new H2('After'),
				new H3('Hidden'),
				new Link('Back', { href: '#contents' }),
			);
			const [contents, chapter] = await read(await renderer.toArrayBuffer());
			expect(chapter.links).toEqual([1]);
			expect(contents.text).toEqual([
				'Before',
				'1: Before on 1',
				'2: After on 2',
			]);
			expect(contents.links).toEqual([1, 2]);
		});

		it(`${backend} gives factory grid and cell IDs priority over automatic slugs`, async () => {
			const renderer = new engine.Renderer().add(
				new TableOfContents(
					({ entries }) =>
						new Grid(
							entries.map(
								({ href }, i) =>
									new Cell(
										new Link(href, {
											href,
											id: i === 0 ? 'intro-2' : undefined,
										}),
									),
							),
							{ id: 'intro', gridTemplateColumns: ['1fr'] },
						),
				),
				new PageBreak(),
				new H1('Intro'),
				new Link('Back', { href: '#intro' }),
				new PageBreak(),
				new H1('Intro'),
				new Link('First entry', { href: '#intro-2' }),
			);
			const [contents, first, second] = await read(
				await renderer.toArrayBuffer(),
			);
			expect(contents.text).toEqual(['#intro-3', '#intro-4']);
			expect(contents.links).toEqual([2, 3]);
			expect(first.links).toEqual([1]);
			expect(second.links).toEqual([1]);
		});
	}
	it(`${backend} reserves explicit ids before slugging repeated and nested headings`, async () => {
		const renderer = new engine.Renderer();
		const heading = new H2('Über uns!');
		renderer.setHeader(new Text('Report'), { height: 24 });
		const available = renderer.contentHeight;
		renderer.add(
			new TableOfContents({ id: 'contents', depth: 2 }),
			new PageBreak(),
			new Column([heading]),
			new PageBreak(),
			heading,
			new H3('Hidden'),
			new PageBreak(),
			new H1('Custom', { id: 'über-uns' }),
		);
		const more = new Delta([
			{ insert: 'More' },
			{ insert: '\n', attributes: { header: 1 } },
		]);
		if (renderer instanceof jspdf.Renderer)
			renderer.addPage(async () => {
				await Promise.resolve();
				expect(renderer.contentHeight).toBe(available);
				return more;
			});
		else renderer.addPage(more);
		renderer.add(
			new Paragraph([{ text: 'First', href: '#über-uns-2' }]),
			new Text('Second', { href: '#über-uns-3' }),
			new Text(Ref.pageLink('#über-uns')),
			new Link('Back', { href: '#contents' }),
			new Link('Web', { href: 'https://example.org/' }),
		);
		const pages = await read(await renderer.toArrayBuffer());
		expect(pages[0].text).not.toContain('Hidden');
		expect(pages[0].links).toEqual([2, 2, 3, 3, 4, 4, 5, 5]);
		expect(pages.at(-1)?.links).toEqual(
			expect.arrayContaining([1, 2, 3, 4, 'https://example.org/']),
		);
		expect(pages.at(-1)?.text).toContain('4');
		expect(heading.settings.id).toBeUndefined();
	});

	it(`${backend} excludes null ids without consuming slugs and resolves link labels after pagination`, async () => {
		const renderer = new engine.Renderer();
		renderer.add(
			new TableOfContents(),
			new H1('Setup', { id: null }),
			backend === 'jsPDF'
				? new Link(
						({ href, title, pageNumber, totalPages }) =>
							`${href} ${title} ${pageNumber}/${totalPages}`,
						{ href: '#setup', width: 180 },
					)
				: new Text(
						[
							'#setup ',
							Ref.title('#setup'),
							' ',
							Ref.pageLink('#setup'),
							'/',
							Ref.page('#last'),
						],
						{ width: 180 },
					),
			new PageBreak(),
			new H2('Setup', { id: undefined }),
			new PageBreak(),
			new Text('Last', { id: 'last' }),
		);
		const pages = await read(await renderer.toArrayBuffer());
		expect(pages[0].links).toEqual([2, 2, 2]);
		expect(pages[0].text.slice(0, 3).sort()).toEqual(['2', 'Setup', 'Setup']);
		const label = pages[0].text.slice(3);
		if (backend === 'jsPDF') expect(label).toEqual(['#setup Setup 2/3']);
		else expect(label.join('').replaceAll(' ', '')).toBe('#setupSetup2/3');
	});

	it(`${backend} uses explicit heading titles without a contents list`, async () => {
		const renderer = new engine.Renderer();
		if (renderer instanceof jspdf.Renderer)
			renderer.setHeader(
				() =>
					new Link(({ title, pageNumber }) => `${title} ${pageNumber}`, {
						href: '#intro',
						width: 120,
					}),
			);
		else
			renderer.setHeader(
				new Text([Ref.titleLink('#intro'), ' ', Ref.page('#intro')], {
					width: 120,
				}),
			);
		renderer.add(new Text('First')).addPage(new H1('Start', { id: 'intro' }));
		const pages = await read(await renderer.toArrayBuffer());
		for (const page of pages) {
			expect(page.text).toContain('Start 2');
			expect(page.links).toEqual([2]);
		}
	});

	it(`${backend} resolves manual entries without generating implicit ids`, async () => {
		const renderer = new engine.Renderer();
		renderer.add(
			new TableOfContents([{ title: 'Start', href: '#start' }], { rowGap: 6 }),
			new PageBreak(),
			new Text('Body', { id: 'start' }),
			new H1('Other'),
		);
		const [contents] = await read(await renderer.toArrayBuffer());
		expect(contents).toMatchObject({ text: ['Start', '2'], links: [2, 2] });
		renderer.add(new Text('Missing', { href: '#other' }));
		const result = await renderer.toArrayBuffer();
		expect(result.pdf).toBeNull();
		expect(result.diagnostics.errors[0].code).toBe('invalid-reference');
	});

	if (backend === 'jsPDF') {
		it(`${backend} renders manual factory entries in supplied order without headings`, async () => {
			const renderer = new engine.Renderer();
			renderer.add(
				new TableOfContents(
					[
						{ title: 'End', href: '#end', level: 4 },
						{ title: 'Start', href: '#start' },
					],
					({ entries }) =>
						new Grid(
							entries.map(
								({ title, href, level }) =>
									new Cell(new Link(`${level}: ${title}`, { href })),
							),
							{ gridTemplateColumns: ['1fr'] },
						),
				),
				new PageBreak(),
				new Text('First', { id: 'start' }),
				new PageBreak(),
				new Text('Last', { id: 'end' }),
			);
			const [contents] = await read(await renderer.toArrayBuffer());
			expect(contents.text).toEqual(['4: End', '1: Start']);
			expect(contents.links).toEqual([3, 2]);
		});

		it(`${backend} omits contents when the factory returns null`, async () => {
			const renderer = new engine.Renderer().add(
				new TableOfContents(({ entries }) => {
					expect(entries.map((entry) => entry.href)).toEqual(['#intro']);
					return null;
				}),
				new H1('Intro'),
			);
			const [page] = await read(await renderer.toArrayBuffer());
			expect(page.text).toEqual(['Intro']);
			expect(JSON.stringify(page.structure)).not.toContain('"role":"TOC"');
		});

		it(`${backend} measures an intrinsic link like its initial factory text`, async () => {
			const renderer = new engine.Renderer();
			const settings = { href: '#start', fontSize: 15, padding: 3 } as const;
			const link = new Link(
				({ pageNumber, totalPages }) =>
					`Installation ${pageNumber}/${totalPages}`,
				settings,
			);
			const initial = await renderer.measure(link);
			expect(initial.width).toBeGreaterThan(40);
			expect(initial.width).toBeCloseTo(
				(await renderer.measure(new Text('Installation 1/1', settings))).width,
			);
			renderer.add(new Text('Start', { id: 'start' }), link);
			const result = await renderer.toArrayBuffer();
			expect(result.metrics.renderPasses).toBe(1);
			expect((await read(result))[0].text).toContain('Installation 1/1');
		});

		it(`${backend} refits a row when a forward link resolves to a wider label`, async () => {
			const renderer = new engine.Renderer();
			renderer.add(
				new Row(
					[
						new Link(
							({ pageNumber, totalPages }) =>
								pageNumber === 1
									? '1'
									: `See page ${pageNumber} of ${totalPages}`,
							{ href: '#last' },
						),
						new Text('Next'),
					],
					{ gap: 10, justifyContent: 'start' },
				),
				new Link(({ title }) => title ?? '', {
					href: '#last',
					width: 'fit-content',
				}),
			);
			for (let i = 2; i < 10; i++) renderer.addPage(new Text('Body'));
			renderer.addPage(new H1('Installation', { id: 'last' }));
			const result = await renderer.toArrayBuffer();
			assert(result.pdf, JSON.stringify(result.diagnostics.errors));
			const { items } = (await extractPdfSnapshot(result.pdf)).pages[0];
			expect(items.map((item) => item.text)).toContain('Installation');
			const label = items.find((item) => item.text === 'See page 10 of 10');
			const next = items.find((item) => item.text === 'Next');
			assert(label && next);
			expect(next.x - label.x - label.width).toBeCloseTo(10, 0);
			expect(result.metrics.passes.map((pass) => pass.reasons)).toEqual([
				[{ type: 'link-label', href: '#last' }],
				[],
			]);
		});
	}
	it(`${backend} draws the resolved page in one pass for equal-size labels`, async () => {
		const renderer = new engine.Renderer();
		renderer.add(
			backend === 'jsPDF'
				? new Link(({ pageNumber }) => `Page ${pageNumber}`, { href: '#last' })
				: new Text(['Page ', Ref.pageLink('#last')]),
		);
		renderer.addPage(new Text('Last', { id: 'last' }));
		const result = await renderer.toArrayBuffer();
		const [first] = await read(result);
		expect(first.text.join(' ')).toBe('Page 2');
		expect(first.links).toEqual([2]);
		expect(result.metrics.renderPasses).toBe(1);
	});

	if (backend === 'jsPDF') {
		it(`${backend} stops when an intrinsic link never stabilizes`, async () => {
			let calls = 0;
			const renderer = new engine.Renderer().add(
				new Text('Start', { id: 'start' }),
				new Link(() => (++calls % 2 ? 'i' : 'W'), { href: '#start' }),
			);
			const result = await renderer.toArrayBuffer();
			expect(result.pdf).toBeNull();
			expect(result.metrics.renderPasses).toBe(10);
			expect(result.diagnostics.errors[0].message).toContain(
				'did not stabilize',
			);
		});

		it(`${backend} resolves an explicit-width link only on its final page pass`, async () => {
			const pages: number[] = [];
			const renderer = new engine.Renderer().add(
				new Link(
					({ pageNumber }) => {
						pages.push(pageNumber);
						return '.';
					},
					{ href: '#last', width: 4 },
				),
			);
			renderer.addPage(new Text('Last', { id: 'last' }));
			const result = await renderer.toArrayBuffer();
			expect(pages).toEqual([2]);
			expect(result.metrics.renderPasses).toBe(1);
			expect((await read(result))[0].text).toEqual(['.']);
		});

		it(`${backend} checks the resolved intrinsic label rather than provisional text`, async () => {
			const renderer = new engine.Renderer().add(
				new Link(
					({ pageNumber }) => (pageNumber === 1 ? 'Provisional' : 'OK'),
					{
						href: '#last',
						maxWidth: 24,
					},
				),
			);
			renderer.addPage(new Text('Last', { id: 'last' }));
			const [page] = await read(await renderer.toArrayBuffer());
			expect(page.text).toEqual(['OK']);
		});

		it(`${backend} checks sideways factory labels against the reserved inner height`, async () => {
			const renderer = new engine.Renderer().add(
				new Link(() => 'A long label', {
					href: '#last',
					writingMode: 'sideways-lr',
					width: 24,
					height: 22,
				}),
				new Text('Last', { id: 'last' }),
			);
			const result = await renderer.toArrayBuffer();
			expect(result.pdf).toBeNull();
			expect(result.diagnostics.errors[0].code).toBe('vertical-overflow');
		});
	}
	it(`${backend} checks native page labels after subtracting vertical padding`, async () => {
		const renderer = new engine.Renderer().add(
			new Link(pageLabel, {
				href: '#last',
				writingMode: 'sideways-lr',
				width: 24,
				height: 22,
				paddingTop: 18,
			}),
			new Text('Last', { id: 'last' }),
		);
		const result = await renderer.toArrayBuffer();
		expect(result.pdf).toBeNull();
		expect(result.diagnostics.errors[0].code).toBe('vertical-overflow');
	});

	it(`${backend} fits short sideways labels and sizes intrinsic heights`, async () => {
		const settings = {
			href: '#last',
			writingMode: 'sideways-lr',
		} as const;
		const fixed = { ...settings, width: 24, height: 22 };
		const renderer = new engine.Renderer().add(
			backend === 'jsPDF' ? new Link(() => 'OK', fixed) : new Link('OK', fixed),
			backend === 'jsPDF'
				? new Link(() => 'A long label', settings)
				: new Link('A long label', settings),
		);
		renderer.addPage(new Text('Last', { id: 'last' }));
		const [page] = await read(await renderer.toArrayBuffer());
		expect(page.text).toEqual(['OK', 'A long label']);
	});

	it(`${backend} checks the final two-digit number against the reserved width`, async () => {
		const renderer = new engine.Renderer();
		renderer.add(
			backend === 'jsPDF'
				? new Link(({ pageNumber }) => String(pageNumber), {
						href: '#last',
						width: 8,
					})
				: new Text(Ref.pageLink('#last'), { width: 8 }),
		);
		for (let i = 2; i < 10; i++) renderer.addPage(new Text('Body'));
		renderer.addPage(new Text('Last', { id: 'last' }));
		const result = await renderer.toArrayBuffer();
		expect(result.pdf).toBeNull();
		expect(result.metrics.renderPasses).toBe(1);
		expect(result.diagnostics.errors[0].code).toBe('horizontal-overflow');
	});

	if (backend === 'jsPDF')
		it(`${backend} excludes headings inside manual contents from automatic lists`, async () => {
			const renderer = new engine.Renderer().add(
				new TableOfContents(),
				new TableOfContents(
					[{ title: 'Index', href: '#intro' }],
					() =>
						new Grid([new Cell(new H2('Index'))], {
							gridTemplateColumns: ['1fr'],
						}),
				),
				new H1('Intro'),
			);
			const [page] = await read(await renderer.toArrayBuffer());
			expect(page.text.sort()).toEqual(['1', 'Index', 'Intro', 'Intro']);
		});

	it(`${backend} reserves closing destinations before generating slugs`, async () => {
		const renderer = new engine.Renderer().add(
			new TableOfContents(),
			new H1('End'),
			new Link('Back', { href: '#end-2' }),
			new PageBreak(),
			new Link('Closing', { href: '#end' }),
		);
		renderer.setEndOfDocument(new Text('Contact', { id: 'end' }));
		const pages = await read(await renderer.toArrayBuffer());
		expect(pages[0].links).toEqual([1, 1, 1]);
		expect(pages[1].links).toEqual([2]);
	});

	it(`${backend} rejects duplicate explicit ids`, async () => {
		const renderer = new engine.Renderer();
		const node = new Text('Repeated', { id: 'same' });
		const result = await renderer.add(node, node).toArrayBuffer();
		expect(result.pdf).toBeNull();
		expect(result.diagnostics.errors[0].code).toBe('invalid-reference');
	});
}
