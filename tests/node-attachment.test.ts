import { describe, expect, it } from 'vitest';
import * as jspdf from '../index.ts';
import * as typst from '../typst.ts';

describe.each([
	['jsPDF', jspdf],
	['Typst', typst],
] as const)('%s node attachment', (_name, engine) => {
	it('builds a component before its document and inherits document defaults', async () => {
		const title = new engine.H2('Title');
		const body = new engine.Text('Body', { width: 100 });
		const row = new engine.Row({ width: 140, flexWrap: 'wrap' });
		row.addNode(body as never);
		const section = new engine.Column();
		section.addNode(title as never).addNode(row as never);
		expect(() => body.maxWidth).toThrow(/attach/i);

		const renderer = new engine.Renderer({
			fontSize: 15,
			headings: { 2: { fontSize: 23 } },
		});
		renderer.addNode(section as never);
		const note = new engine.Text('Note', { fontSize: 10, width: 60 });
		row.addNode(note as never);
		expect(body.renderer).toBe(renderer);
		expect(note.renderer).toBe(renderer);
		expect(row.wraps).toHaveLength(0);
		await section.prepareForRender();
		expect(row.wraps).toHaveLength(2);
		expect(body.maxWidth).toBe(renderer.contentWidth);
		expect(body.settings.fontSize).toBe(15);
		expect(title.settings.fontSize).toBe(23);
		expect(note.settings.fontSize).toBe(10);
	});

	it('attaches page and footer factory results with the active page width', async () => {
		const renderer = new engine.Renderer({ size: [300, 500], margin: 20 });
		const body = new engine.Paragraph('Body');
		expect(() => body.width).toThrow(/attach/i);
		const footers: (typeof body)[] = [];
		renderer.setFooter(
			() => {
				const footer = new engine.Paragraph('Footer');
				footers.push(footer);
				return footer as never;
			},
			{ height: 40 },
		);
		renderer.addPage(
			async () =>
				new engine.Column({ width: 260 }).addNode(body as never) as never,
		);
		const { pdf, diagnostics } = await renderer.toArrayBuffer();
		expect(diagnostics.errors).toEqual([]);
		expect(pdf).not.toBeNull();
		expect(body.renderer).toBe(renderer);
		expect(body.width).toBeCloseTo(260);
		expect(footers.length).toBeGreaterThan(0);
		for (const footer of footers) expect(footer.renderer).toBe(renderer);
	});

	it.each([
		'addNode',
		'addPage',
		'setHeader',
		'setFooter',
		'setEndOfDocument',
	] as const)(
		'%s binds a subtree immediately and rejects a second owner',
		(method) => {
			const child = new engine.Paragraph('Contents');
			const root = new engine.Column().addNode(child as never);
			const owner = new engine.Renderer();
			owner[method](root as never);
			expect(child.renderer).toBe(owner);
			const other = new engine.Renderer();
			expect(() => other[method](root as never)).toThrow(/different renderer/i);
			const parent = new engine.Column();
			other.addNode(parent as never);
			expect(() => parent.addNode(child as never)).toThrow(
				/different renderer/i,
			);
			expect(() => new engine.Column().addNode(child as never)).toThrow(
				/detached container/i,
			);
			expect(child.parent).toBe(root);
			expect(child.renderer).toBe(owner);
		},
	);
});
