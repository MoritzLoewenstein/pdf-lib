import { describe, expect, it, vi } from 'vitest';
import { Node } from '../jspdf/Node.ts';
import type { Renderer } from '../jspdf/Renderer.ts';
import { Text } from '../jspdf/Text.ts';

function createRendererMock() {
	const doc = {
		splitTextToSize: vi.fn<Renderer['doc']['splitTextToSize']>((text) =>
			String(text).split('\n'),
		),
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
		setTextColor: vi.fn(),
		text: vi.fn<Renderer['doc']['text']>(),
		internal: {
			pageSize: {
				height: 1000,
			},
		},
	};

	const renderer = {
		lineHeight: 1.15,
		doc,
		fontFamily: () => 'helvetica',
		marginBottom: 0,
		contentWidth: 1000,
		contentHeight: 900,
		totalPageMargins: 100,
	};
	return renderer as typeof renderer & Renderer;
}

describe('Text writingMode', () => {
	it('renders bottom-to-top text rotated 90 degrees left', async () => {
		const renderer = createRendererMock();
		const parent = new Node({ width: 220 }).attach(renderer);
		const node = new Text('Vertical', {
			width: 120,
			paddingLeft: 5,
			paddingRight: 5,
			paddingTop: 7,
			textAlign: 'right',
			writingMode: 'sideways-lr',
		});

		node.setParent(parent);
		await node.prepareForRender();
		await node.render(10, 20);

		expect(renderer.doc.text).toHaveBeenCalledTimes(1);
		const [lines, , y, options] = renderer.doc.text.mock.calls[0];
		expect(lines).toEqual(['Vertical']);
		expect(y).toBe(67);
		expect(options).toMatchObject({
			align: 'left',
			baseline: 'alphabetic',
			angle: 90,
		});
	});

	it('keeps default horizontal text without rotation angle', async () => {
		const renderer = createRendererMock();
		const parent = new Node({ width: 220 }).attach(renderer);
		const node = new Text('Horizontal', {
			width: 120,
			paddingLeft: 4,
			paddingRight: 4,
			paddingTop: 6,
			textAlign: 'left',
		});

		node.setParent(parent);
		await node.prepareForRender();
		await node.render(10, 20);

		const [, , , options] = renderer.doc.text.mock.calls[0];
		expect(options).toMatchObject({
			align: 'left',
		});
		expect(options?.angle).toBeUndefined();
	});

	it('uses available height (not width) to split bottom-to-top text', async () => {
		const renderer = createRendererMock();
		const parent = new Node({ width: 220 }).attach(renderer);
		const node = new Text('Very long vertical text '.repeat(10), {
			width: 40,
			writingMode: 'sideways-lr',
		});

		node.setParent(parent);
		expect(renderer.doc.splitTextToSize).not.toHaveBeenCalled();
		await node.prepareForRender();
		expect(renderer.doc.splitTextToSize.mock.calls[0][1]).toBe(900);

		node.fixedHeight = 180;
		await node.prepareForRender();
		await node.render(0, 0);

		const splitCalls = renderer.doc.splitTextToSize.mock.calls;
		expect(splitCalls[splitCalls.length - 1][1]).toBe(180);
	});
});
