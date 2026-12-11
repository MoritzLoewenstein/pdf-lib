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
		getLineHeightFactor: () => 1.15,
		setTextColor: vi.fn(),
		text: vi.fn<Renderer['doc']['text']>(),
		internal: {
			pageSize: {
				height: 1000,
			},
		},
	};

	const renderer = {
		doc,
		toPDFUnit: (value: number) => value,
		fromPDFUnit: (value: number) => value,
		toPt: (value: number) => value,
		marginBottom: 0,
		contentWidth: 1000,
		totalPageMargins: 100,
	};
	return renderer as typeof renderer & Renderer;
}

describe('Text textOrientation', () => {
	it('renders bottom-to-top text rotated 90 degrees left', async () => {
		const renderer = createRendererMock();
		const parent = new Node(renderer, { width: 220 });
		const node = new Text(renderer, 'Vertical', {
			width: 120,
			paddingLeft: 5,
			paddingRight: 5,
			paddingTop: 7,
			textAlign: 'right',
			textOrientation: 'bottom-to-top',
		});

		node.setParent(parent);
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
		const parent = new Node(renderer, { width: 220 });
		const node = new Text(renderer, 'Horizontal', {
			width: 120,
			paddingLeft: 4,
			paddingRight: 4,
			paddingTop: 6,
			textAlign: 'left',
		});

		node.setParent(parent);
		await node.render(10, 20);

		const [, , , options] = renderer.doc.text.mock.calls[0];
		expect(options).toMatchObject({
			align: 'left',
		});
		expect(options.angle).toBeUndefined();
	});

	it('uses available height (not width) to split bottom-to-top text', async () => {
		const renderer = createRendererMock();
		const parent = new Node(renderer, { width: 220 });
		const node = new Text(renderer, 'Very long vertical text '.repeat(10), {
			width: 40,
			textOrientation: 'bottom-to-top',
		});

		node.setParent(parent);
		expect(renderer.doc.splitTextToSize.mock.calls[0][1]).toBe(900);

		node.fixedHeight = 180;
		await node.render(0, 0);

		const splitCalls = renderer.doc.splitTextToSize.mock.calls;
		expect(splitCalls[splitCalls.length - 1][1]).toBe(180);
	});
});
