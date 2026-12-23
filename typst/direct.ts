import { convertColor } from '../shared/util.ts';
import { Column, flowGap, type Node, PageBreak, Text } from './nodes.ts';

export function rgba(value: unknown) {
	const [r, g, b, a = 1] = convertColor(value);
	return [r, g, b, a * 255].map(Math.round);
}

// Only flatten boxes whose containing region is already the page body.
// Decline the whole document before loading either WASM, never mix layouts.
export function directFlow(
	nodes: readonly Node[],
	lineHeight: number,
	height: number,
	gap = 0,
) {
	const body: (
		| { kind: 'break'; weak: boolean }
		| {
				kind: 'text';
				text: string;
				width?: number;
				gap: number;
				size: number;
				factor: number;
				bold: boolean;
				italic: boolean;
				color: number[];
		  }
	)[] = [];
	for (const [i, node] of nodes.entries()) {
		const previous = nodes[i - 1];
		if (node instanceof Column) {
			const s = node.settings;
			if (
				node.parent ||
				!node.plainPageColumn ||
				node.needsHeight ||
				s.width === 'fit-content' ||
				s.alignItems ||
				s.id ||
				(previous && !(previous instanceof PageBreak)) ||
				(nodes[i + 1] && !(nodes[i + 1] instanceof PageBreak))
			)
				return;
			const items = directFlow(
				node.layoutChildren,
				lineHeight,
				height,
				s.rowGap ?? s.gap,
			);
			if (!items) return;
			for (const item of items) body.push(item);
			continue;
		}
		if (node instanceof PageBreak) {
			if (body.length || !node.skipIfEmpty)
				body.push({ kind: 'break', weak: node.skipIfEmpty });
			continue;
		}
		if (!(node instanceof Text) || node.constructor !== Text) return;
		const s = node.settings;
		if (
			!s.fontSize ||
			!node.splittable ||
			node.minHeight ||
			node.breakAfter !== 'auto' ||
			(s.width !== 'fit-content' && node.width <= 0) ||
			s.maxWidth !== undefined ||
			s.alignSelf ||
			s.textAlign !== 'left' ||
			s.textBoxTrim !== 'none' ||
			s.pageParts ||
			s.linkFactory ||
			s.backgroundColor ||
			s.backgroundImage ||
			s.id ||
			s.fillLastPage ||
			node.lineAdvance > height
		)
			return;
		const text = node.plainParagraph;
		if (!text) return;
		body.push({
			kind: 'text',
			text: text.replaceAll('\r\n', '\n'),
			width: s.width === 'fit-content' ? undefined : node.width,
			gap:
				previous && !(previous instanceof PageBreak)
					? flowGap(node, previous) + gap
					: 0,
			size: s.fontSize,
			factor: s.lineHeight ?? lineHeight,
			bold: s.fontWeight === 'bold',
			italic: s.fontStyle === 'italic',
			color: rgba(s.color),
		});
	}
	return body.length ? body : undefined;
}
