import { describe, expect, it, vi } from 'vitest';
import { Delta, type DeltaAttributes } from '../index.ts';
import { RichTextFlow } from '../jspdf/Delta.ts';
import { Node } from '../jspdf/Node.ts';
import type { Renderer } from '../jspdf/Renderer.ts';

function deltaLayout(...args: ConstructorParameters<typeof Delta>) {
	const node = new Delta(...args);
	return new RichTextFlow(node.blocks, node.settings);
}

function createRendererMock(pageHeight = 1000) {
	let fontSize = 12;
	const doc = {
		setFontSize: vi.fn((value: number) => {
			fontSize = value;
		}),
		getFontSize: () => fontSize,
		setFont: vi.fn().mockReturnThis(),
		getFont: () => ({
			fontName: 'helvetica',
			fontStyle: 'normal',
			encoding: 'WinAnsiEncoding',
			metadata: { ascender: 800, decender: -200 },
		}),
		setTextColor: vi.fn(),
		setDrawColor: vi.fn(),
		setFillColor: vi.fn(),
		setLineWidth: vi.fn(),
		line: vi.fn(),
		circle: vi.fn<Renderer['doc']['circle']>(),
		text: vi.fn<Renderer['doc']['text']>(),
		link: vi.fn(),
		getTextWidth: vi.fn(
			(text: string) => String(text).length * fontSize * 0.45,
		),
		internal: {
			scaleFactor: 1,
			pageSize: {
				height: pageHeight,
			},
		},
	};

	const renderer = {
		fontSize: 12,
		lineHeight: 1.2,
		fontFamily: (name?: string) => name ?? 'helvetica',
		doc,
		totalPageMargins: 50,
		marginBottom: 0,
		contentWidth: 1000,
		getImageDimensions: vi.fn(async () => ({ width: 200, height: 100 })),
		renderImage: vi.fn<Renderer['renderImage']>(),
	};
	const mock = renderer as typeof renderer & Renderer;
	mock.renderImage.mockResolvedValue(mock);
	return mock;
}

function getRenderedTextCalls(renderer: ReturnType<typeof createRendererMock>) {
	return renderer.doc.text.mock.calls.map((call) => ({
		text: String(call[0]),
		x: call[1],
		y: call[2],
		options: call[3],
	}));
}

describe('Delta', () => {
	it('renders bold, italic, underlined text and links', async () => {
		const renderer = createRendererMock();
		const parent = new Node({ width: 320 }).attach(renderer);
		const node = deltaLayout(
			{
				ops: [
					{ insert: 'Bold', attributes: { bold: true } },
					{ insert: ' ' },
					{ insert: 'Italic', attributes: { italic: true } },
					{ insert: ' ' },
					{ insert: 'Underlined', attributes: { underline: true } },
					{ insert: ' ' },
					{
						insert: 'Link',
						attributes: { link: 'https://example.com' },
					},
					{ insert: '\n' },
				],
			},
			{ width: 320 },
		);
		node.setParent(parent);

		await node.prepareForRender();
		await node.render(10, 20);

		expect(renderer.doc.setFont).toHaveBeenCalledWith('helvetica', 'bold');
		expect(renderer.doc.setFont).toHaveBeenCalledWith('helvetica', 'italic');
		expect(renderer.doc.line).toHaveBeenCalled();
		expect(renderer.doc.link).toHaveBeenCalledWith(
			expect.any(Number),
			expect.any(Number),
			expect.any(Number),
			expect.any(Number),
			{ url: 'https://example.com' },
		);
	});

	it('renders ordered markers and draws unordered bullets', async () => {
		const renderer = createRendererMock();
		const parent = new Node({ width: 320 }).attach(renderer);
		const node = deltaLayout(
			{
				ops: [
					{ insert: 'First' },
					{ insert: '\n', attributes: { list: 'ordered' } },
					{ insert: 'Second' },
					{ insert: '\n', attributes: { list: 'ordered' } },
					{ insert: 'Bullet' },
					{ insert: '\n', attributes: { list: 'bullet' } },
				],
			},
			{ width: 320 },
		);
		node.setParent(parent);

		await node.prepareForRender();
		await node.render(0, 0);

		const renderedTexts = renderer.doc.text.mock.calls.map((call) =>
			String(call[0]),
		);
		expect(renderedTexts).toContain('1.');
		expect(renderedTexts).toContain('2.');
		expect(renderer.doc.circle).toHaveBeenCalledTimes(1);
	});

	it('continues ordered numbering across nested lists and resets it at a paragraph', async () => {
		const renderer = createRendererMock();
		const lines: DeltaAttributes[] = [
			{ list: 'ordered' },
			{ list: 'ordered', indent: 1 },
			{ list: 'bullet', indent: 2 },
			{ list: 'ordered', indent: 1 },
			{ list: 'bullet', indent: 1 },
			{ list: 'ordered' },
			{ list: 'ordered', indent: 1 },
			{},
			{ list: 'ordered' },
		];
		const node = deltaLayout(
			{
				ops: lines.flatMap((attributes, i) => [
					{ insert: `Item ${i}` },
					{ insert: '\n', attributes },
				]),
			},
			{ width: 320 },
		);
		node.setParent(new Node({ width: 320 }).attach(renderer));
		await node.prepareForRender();
		await node.render(0, 0);

		const markers = renderer.doc.text.mock.calls
			.map(([text]) => text)
			.filter((text) => typeof text === 'string' && /^\d+\.$/.test(text));
		expect(markers).toEqual(['1.', '1.', '2.', '2.', '1.', '1.']);
	});

	it('wraps at whitespace before splitting a word', async () => {
		const renderer = createRendererMock();
		const parent = new Node({ width: 48 }).attach(renderer);
		const node = deltaLayout(
			{
				ops: [{ insert: 'Hello world\n' }],
			},
			{ width: 48 },
		);
		node.setParent(parent);

		await node.prepareForRender();
		await node.render(0, 0);

		const renderedTexts = renderer.doc.text.mock.calls.map((call) =>
			String(call[0]),
		);
		expect(renderedTexts).toContain('Hello ');
		expect(renderedTexts).toContain('world');
		expect(renderedTexts).not.toContain('Hello wo');
	});

	it('renders image embeds using renderer image helpers', async () => {
		const renderer = createRendererMock();
		const parent = new Node({ width: 300 }).attach(renderer);
		const node = deltaLayout(
			{
				ops: [{ insert: { image: 'https://cdn.example.com/demo.png' } }],
			},
			{ width: 300 },
		);
		node.setParent(parent);

		await node.prepareForRender();
		await node.render(12, 24);

		expect(renderer.getImageDimensions).toHaveBeenCalledWith(
			'https://cdn.example.com/demo.png',
		);
		expect(renderer.renderImage).toHaveBeenCalledTimes(1);
		const [source, x, y, width, height] = renderer.renderImage.mock.calls[0];
		expect(source).toBe('https://cdn.example.com/demo.png');
		expect(x).toBe(12);
		expect(y).toBeGreaterThan(24);
		expect(width).toBeLessThanOrEqual(300);
		expect(height).toBeGreaterThan(0);
	});

	it('does not add a phantom blank line between an image and following text', async () => {
		const renderer = createRendererMock();
		const parent = new Node({ width: 300 }).attach(renderer);
		const node = deltaLayout(
			{
				ops: [
					{ insert: { image: 'https://cdn.example.com/demo.png' } },
					{ insert: '\n' },
					{ insert: 'Hello\nWhaddup?\nim large\n' },
				],
			},
			{
				width: 300,
				image: { marginTop: 0, marginBottom: 0 },
			},
		);
		node.setParent(parent);

		await node.prepareForRender();
		await node.render(0, 0);

		const firstTextCall = getRenderedTextCalls(renderer).find(
			(call) => call.text === 'Hello',
		);
		expect(firstTextCall).toBeDefined();
		// Mock ascent is 0.8em; a 1.2em line adds 0.1em above and below.
		expect(firstTextCall?.y).toBeCloseTo(100 + 12 * 0.9);
	});

	it('starts small caption text directly below an image when margins are zero', async () => {
		const renderer = createRendererMock();
		const parent = new Node({ width: 300 }).attach(renderer);
		const node = deltaLayout(
			{
				ops: [
					{ insert: { image: 'https://cdn.example.com/demo.png' } },
					{ insert: '\n' },
					{ insert: 'Caption text', attributes: { size: 'small' } },
					{ insert: '\n' },
				],
			},
			{
				width: 300,
				image: { marginTop: 0, marginBottom: 0 },
			},
		);
		node.setParent(parent);

		await node.prepareForRender();
		await node.render(0, 0);

		const firstTextCall = getRenderedTextCalls(renderer).find(
			(call) => call.text === 'Caption text',
		);
		expect(firstTextCall).toBeDefined();
		expect(firstTextCall?.y).toBeCloseTo(100 + 12 * 0.9);
	});

	it('starts list content directly below an image without inserting an extra line', async () => {
		const renderer = createRendererMock();
		const parent = new Node({ width: 300 }).attach(renderer);
		const node = deltaLayout(
			{
				ops: [
					{ insert: { image: 'https://cdn.example.com/demo.png' } },
					{ insert: '\n' },
					{ insert: 'Bullet item' },
					{ insert: '\n', attributes: { list: 'bullet', size: 10 } },
				],
			},
			{
				width: 300,
				lineHeight: 1.6,
				image: { marginTop: 0, marginBottom: 0 },
			},
		);
		node.setParent(parent);

		await node.prepareForRender();
		await node.render(0, 0);

		const firstTextCall = getRenderedTextCalls(renderer).find(
			(call) => call.text === 'Bullet item',
		);
		expect(firstTextCall).toBeDefined();
		expect(firstTextCall?.y).toBeCloseTo(100 + 12 * 1.1);
		expect(renderer.doc.circle).toHaveBeenCalledTimes(1);
		expect(renderer.doc.circle.mock.calls[0][1]).toBeCloseTo(109.6);
	});

	it('keeps mixed inline formatting aligned immediately below an image', async () => {
		const renderer = createRendererMock();
		const parent = new Node({ width: 300 }).attach(renderer);
		const node = deltaLayout(
			{
				ops: [
					{ insert: { image: 'https://cdn.example.com/demo.png' } },
					{ insert: '\n' },
					{ insert: 'Bold', attributes: { bold: true } },
					{ insert: ' ' },
					{ insert: 'Italic', attributes: { italic: true } },
					{ insert: '\n' },
				],
			},
			{
				width: 300,
				image: { marginTop: 0, marginBottom: 0 },
			},
		);
		node.setParent(parent);

		await node.prepareForRender();
		await node.render(0, 0);

		const renderedTextCalls = getRenderedTextCalls(renderer).filter(
			(call) => call.text === 'Bold' || call.text === 'Italic',
		);
		expect(renderedTextCalls).toHaveLength(2);
		expect(renderedTextCalls[0]?.y).toBeCloseTo(100 + 12 * 0.9);
		expect(renderedTextCalls[1]?.y).toBeCloseTo(100 + 12 * 0.9);
	});

	it.each([['\n\n'], ['\n', '\n'], ['', '\n', '', '\n']])(
		'preserves intentional blank lines after images with ops %j',
		async (...newlines) => {
			const renderer = createRendererMock();
			const parent = new Node({ width: 300 }).attach(renderer);
			const node = deltaLayout(
				{
					ops: [
						{ insert: { image: 'https://cdn.example.com/demo.png' } },
						...newlines.map((insert) => ({ insert })),
						{ insert: 'Hello\n' },
					],
				},
				{
					width: 300,
					image: { marginTop: 0, marginBottom: 0 },
				},
			);
			node.setParent(parent);

			await node.prepareForRender();
			await node.render(0, 0);

			const firstTextCall = getRenderedTextCalls(renderer).find(
				(call) => call.text === 'Hello',
			);
			expect(firstTextCall).toBeDefined();
			expect(firstTextCall?.y).toBeCloseTo(100 + 12 * 1.2 + 12 * 0.9);
		},
	);

	it('splits long delta content across pages', async () => {
		const renderer = createRendererMock(120);
		renderer.totalPageMargins = 20;
		const parent = new Node({ width: 260 }).attach(renderer);
		const lines = Array.from({ length: 14 }, (_, index) => ({
			insert: `Line ${index + 1}\n`,
		}));
		const node = deltaLayout({ ops: lines }, { width: 260 });
		node.setParent(parent);

		await node.prepareForRender();
		const splits = node.split(35);

		expect(splits.length).toBeGreaterThan(1);
		for (const [index, split] of splits.entries()) {
			const y = index === 0 ? 35 : 20;
			expect(y + split.totalHeight).toBeLessThanOrEqual(120);
			await split.render(0, y);
		}
		expect(getRenderedTextCalls(renderer).map((call) => call.text)).toEqual(
			Array.from({ length: 14 }, (_, index) => `Line ${index + 1}`),
		);
	});
});
