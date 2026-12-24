import { borderRadii } from '../shared/borders.ts';
import { points } from '../shared/length.ts';
import { fixedMargin } from '../shared/margins.ts';
import { parseLink } from '../shared/util.ts';
import { rgba } from './direct.ts';
import { exportGrid } from './direct-grid.ts';
import { directBackground, exportImage } from './direct-image.ts';
import { directLimit } from './direct-limit.ts';
import { compactLabel, directText } from './direct-text.ts';
import type { TypstDocument } from './document.ts';
import {
	Column,
	Image,
	Node,
	PageBreak,
	RichTextFlow,
	Row,
	Text,
} from './nodes.ts';
import { GridBase } from './table.ts';

function length(value: number | string | undefined) {
	if (value === undefined || value === 'auto') return value;
	if (value === 'fit-content') return 'fit';
	return typeof value === 'number'
		? { fixed: value }
		: { percent: parseFloat(value) / 100 };
}

// Serialize constraints before any node has been assigned a track or measured.
export async function exportNode(
	renderer: TypstDocument,
	node: Node,
): Promise<object> {
	if (node instanceof PageBreak) return { body: { break: node.skipIfEmpty } };
	const lower = (child: Node) => exportNode(renderer, child);
	const s = node.settings;
	const result: Record<string, unknown> = {};
	if (node instanceof Text || node instanceof RichTextFlow) {
		const size = node.settings.fontSize ?? renderer.fontSize;
		const label = node instanceof Text && size > 0 && compactLabel(node);
		if (label)
			result.body = {
				label: [
					label,
					size,
					node.settings.lineHeight ?? renderer.lineHeight,
					node.settings.fontWeight === 'bold',
				],
			};
		else {
			const images = new Map<Node, object>();
			if (node instanceof RichTextFlow) {
				const max = node.settings.image?.maxWidth;
				await Promise.all(
					node.layoutChildren.map(async (child) => {
						const image = await lower(child);
						images.set(
							child,
							max === undefined
								? image
								: { ...image, maxWidth: length(points(max)) },
						);
					}),
				);
			}
			const text = directText(
				node,
				renderer,
				(child) => images.get(child),
				false,
				true,
			);
			if (!text) throw new Error('Unsupported direct text content.');
			result.body = { text };
		}
		if (node instanceof Text) {
			const limit = directLimit(node, renderer, true);
			if (limit) result.limit = limit;
			if (node.settings.alignContent)
				result.alignContent = node.settings.alignContent;
		}
	} else if (node instanceof GridBase) {
		const grid = await exportGrid(node, renderer, lower);
		if (!grid) throw new Error('Unsupported direct grid content.');
		result.body = { grid };
	} else if (node instanceof Row || node instanceof Column) {
		const children = await Promise.all(node.layoutChildren.map(lower));
		result.body =
			node instanceof Row ? { row: children } : { column: children };
		if (node.settings.alignItems && node.settings.alignItems !== 'start')
			result.alignItems = node.settings.alignItems;
		if (
			node.settings.justifyContent &&
			node.settings.justifyContent !== 'start'
		)
			result.justify = node.settings.justifyContent;
		const rowGap =
			node.settings.rowGap ??
			(node instanceof Column ? node.settings.gap : undefined);
		if (rowGap) result.rowGap = rowGap;
		if (node instanceof Row) {
			if (node.settings.columnGap) result.columnGap = node.settings.columnGap;
			if (node.settings.flexWrap === 'wrap') result.wrap = true;
		}
	} else if (node instanceof Image)
		result.body = { image: await exportImage(node, renderer) };
	else if (node.constructor === Node) result.body = 'space';
	else throw new Error('Custom nodes require the Typst source renderer.');
	if (!(node instanceof GridBase)) {
		if (s.width !== undefined) result.width = length(s.width);
		if (s.maxWidth !== undefined) result.maxWidth = length(s.maxWidth);
	}
	if (typeof s.height === 'number') result.height = s.height;
	if (s.minHeight) result.minimum = s.minHeight;
	if (s.flexBasis !== undefined) result.basis = length(s.flexBasis);
	if (s.flexGrow !== undefined) result.grow = s.flexGrow;
	if (s.alignSelf) result.alignSelf = s.alignSelf;
	if (s.fillLastPage) result.fillLast = true;
	if (s.marginTop === 'auto') result.autoMargin = true;
	const row = node.parent instanceof Row;
	const topMargin = row ? fixedMargin(s.marginTop) : node.flowMarginTop;
	const bottomMargin = row ? s.marginBottom : node.flowMarginBottom;
	if (topMargin) result.marginTop = topMargin;
	if (bottomMargin) result.marginBottom = bottomMargin;
	if (!node.splittable) result.unbreakable = true;
	if (node.breakAfter === 'avoid') result.sticky = true;
	const { left, top, right, bottom } = node.insets;
	if (left || top || right || bottom) result.inset = [left, top, right, bottom];
	const b = node.borders;
	if (b.left || b.top || b.right || b.bottom)
		result.borders = [b.left, b.top, b.right, b.bottom].map(
			(edge) => edge && [edge.width, rgba([...edge.color, edge.opacity])],
		);
	const radii = borderRadii(s);
	if (radii.some(Boolean)) result.radii = radii;
	if (s.backgroundColor) result.fill = rgba(s.backgroundColor);
	if (s.backgroundImage)
		result.background = await directBackground(s, renderer, node);
	if (s.id != null && (!(node instanceof Text) || node.settings.headingLevel))
		result.id = s.id;
	if (s.href) result.href = parseLink(s.href) ?? undefined;
	return result;
}
