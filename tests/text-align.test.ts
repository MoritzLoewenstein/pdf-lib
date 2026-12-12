import { describe, expect, it, vi } from 'vitest';
import { Node } from '../jspdf/Node.ts';
import type { Renderer } from '../jspdf/Renderer.ts';
import { Text } from '../jspdf/Text.ts';

function createRendererMock() {
	const doc = {
		splitTextToSize: vi.fn((text: string) => String(text).split('\n')),
		getTextDimensions: vi.fn((text: string | string[]) => {
			const lines = Array.isArray(text) ? text : [String(text)];
			const maxLength = lines.reduce(
				(max, line) => Math.max(max, String(line).length),
				0,
			);
			return {
				w: maxLength * 5,
				h: lines.length * 10,
			};
		}),
		setFontSize: vi.fn(),
		setFont: vi.fn(),
		getFont: () => ({ postScriptName: 'Helvetica', metadata: {} }),
		getLineHeightFactor: () => 1.15,
		setTextColor: vi.fn(),
		text: vi.fn(),
		internal: {
			pageSize: {
				height: 1000,
			},
		},
	};

	const renderer = {
		doc,
		fontFamily: () => 'helvetica',
		marginBottom: 0,
		contentWidth: 1000,
		totalPageMargins: 100,
	};
	return renderer as typeof renderer & Renderer;
}

describe('Text textAlign', () => {
	it('positions center-aligned text at center of inner box', async () => {
		const renderer = createRendererMock();
		const parent = new Node({ width: 300 }).attach(renderer);
		const node = new Text('Centered', {
			width: 200,
			paddingLeft: 10,
			paddingRight: 10,
			textAlign: 'center',
		});

		node.setParent(parent);
		await node.prepareForRender();
		// innerWidth = 200 - 2 * 10 = 180
		// textX = x(50) + paddingLeft(10) + innerWidth(180) / 2 = 150
		await node.render(50, 20);

		expect(renderer.doc.text).toHaveBeenCalledTimes(1);
		const [lines, x, , options] = renderer.doc.text.mock.calls[0];
		expect(lines).toEqual(['Centered']);
		expect(x).toBe(150);
		expect(options).toMatchObject({
			align: 'center',
		});
	});

	it('positions right-aligned text at right edge of inner box', async () => {
		const renderer = createRendererMock();
		const parent = new Node({ width: 300 }).attach(renderer);
		const node = new Text('Right', {
			width: 200,
			paddingLeft: 10,
			paddingRight: 10,
			textAlign: 'right',
		});

		node.setParent(parent);
		await node.prepareForRender();
		// innerWidth = 200 - 2 * 10 = 180
		// textX = x(50) + paddingLeft(10) + innerWidth(180) = 240
		await node.render(50, 20);

		expect(renderer.doc.text).toHaveBeenCalledTimes(1);
		const [, x, , options] = renderer.doc.text.mock.calls[0];
		expect(x).toBe(240);
		expect(options).toMatchObject({
			align: 'right',
		});
	});

	it('positions left-aligned text at left edge of inner box', async () => {
		const renderer = createRendererMock();
		const parent = new Node({ width: 300 }).attach(renderer);
		const node = new Text('Left', {
			width: 200,
			paddingLeft: 10,
			paddingRight: 10,
			textAlign: 'left',
		});

		node.setParent(parent);
		await node.prepareForRender();
		// textX = x(50) + paddingLeft(10) = 60
		await node.render(50, 20);

		expect(renderer.doc.text).toHaveBeenCalledTimes(1);
		const [, x, , options] = renderer.doc.text.mock.calls[0];
		expect(x).toBe(60);
		expect(options).toMatchObject({
			align: 'left',
		});
	});
});
