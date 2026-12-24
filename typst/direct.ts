import { borderRadii } from '../shared/borders.ts';
import { alignment } from '../shared/node-settings.ts';
import type { BackgroundSettings } from '../shared/types.ts';
import { convertColor, parseLink } from '../shared/util.ts';
import { directGrid } from './direct-grid.ts';
import { directBackground, directImage } from './direct-image.ts';
import { directLimit } from './direct-limit.ts';
import { compactLabel, directText } from './direct-text.ts';
import type { TypstDocument } from './document.ts';
import {
	Column,
	flowGap,
	Image,
	Node,
	Page,
	PageBreak,
	RichTextFlow,
	Row,
	Svg,
	Text,
} from './nodes.ts';
import { GridBase } from './table.ts';

export type DirectItem = {
	body: object;
	path?: string;
	limit?: ReturnType<typeof directLimit>;
	flex?: boolean;
	height?: number;
	width?: number;
	gap?: number;
	grow?: number;
	href?: string;
	id?: string;
	minimum?: number;
	unbreakable?: boolean;
	sticky?: boolean;
	align?: 'start' | 'center' | 'end';
	inset?: number[];
	borders?: ([number, number[]] | undefined | null)[];
	radii?: number[];
	fill?: number[];
	background?: Awaited<ReturnType<typeof directBackground>>;
};

// Resolve definite tracks before positioning artwork. Leave unknown text
// bases to the typesetter rather than estimating them from character counts.
function allocate(node: Node, heights: Map<Node, number>, target?: number) {
	if (
		node instanceof Column &&
		node.needsHeight &&
		node.minHeight &&
		node.fixedHeight < 0
	)
		target = Math.max(target ?? 0, node.minHeight);
	if (target !== undefined && node.fixedHeight < 0 && node.height > target)
		target = undefined;
	if (target !== undefined) heights.set(node, target);
	const height = target ?? node.fixedHeight;
	if (node instanceof Row) {
		for (const line of node.wraps.length ? node.wraps : [node]) {
			const track =
				height >= 0
					? height - node.totalInsetY
					: Math.max(
							0,
							line.minHeight - line.totalInsetY,
							...line.nodes.map((child) => child.fixedHeight),
						);
			for (const child of line.nodes) {
				const stretch =
					track > 0 &&
					line.needsCellHeight(child) &&
					(child instanceof Row ||
						(child instanceof Column && child.needsHeight) ||
						(child instanceof Image && child.settings.objectFit) ||
						(child instanceof Text && child.minHeight));
				allocate(
					child,
					heights,
					stretch ? Math.max(child.minHeight, track) : undefined,
				);
			}
		}
		return;
	}
	if (node instanceof Column && height >= 0 && node.needsHeight) {
		const children = node.layoutChildren.filter((child) => !child.emptyFlowBox);
		const weight = children.reduce(
			(sum, child) => sum + (child.settings.flexGrow ?? 0),
			0,
		);
		if (
			weight &&
			children.every(
				(child) =>
					child.fixedHeight >= 0 ||
					child.constructor === Node ||
					child instanceof Image ||
					(child instanceof Column && child.needsHeight),
			)
		) {
			const used = node.measuredStackHeight(
				children,
				new Map(children.map((child) => [child, child.height])),
			);
			const extra = Math.max(0, height - (used ?? height)) / weight;
			for (const child of children) {
				const grow = child.settings.flexGrow;
				allocate(
					child,
					heights,
					grow
						? (child.fixedHeight >= 0 ? child.fixedHeight : child.height) +
								grow * extra
						: undefined,
				);
			}
			return;
		}
	}
	for (const child of node.layoutChildren) allocate(child, heights);
}

export function rgba(value: unknown) {
	const [r, g, b, a = 1] = convertColor(value);
	return [r, g, b, a * 255].map(Math.round);
}

// Resolve asynchronous resources before lowering the synchronous cell and box trees.
export async function directFlow(
	renderer: TypstDocument,
	roots: Node[],
	last = false,
	placements?: Map<Node, DirectItem>,
) {
	const art = new Map<Node, Awaited<ReturnType<typeof directImage>>>();
	const paint = new Map<
		BackgroundSettings,
		Awaited<ReturnType<typeof directBackground>>
	>();
	const jobs: Promise<void>[] = [];
	const allocated = new Map<Node, number>();
	function assets(node: Node) {
		if (node.measurementOnly) return;
		if (node instanceof Image)
			jobs.push(
				directImage(node, renderer, allocated.get(node)).then((image) => {
					art.set(node, image);
				}),
			);
		function background(settings: BackgroundSettings, box?: Node) {
			if (settings.backgroundImage)
				jobs.push(
					directBackground(settings, renderer, box).then((layer) => {
						paint.set(settings, layer);
					}),
				);
		}
		background(node.settings, node);
		if (node instanceof GridBase)
			for (const settings of node.cellBackgrounds) background(settings);
		for (const child of node.layoutChildren) assets(child);
	}
	await Promise.all(
		roots.map((node) => node.measurementOnly || node.prepareForRender()),
	);
	for (const root of roots) {
		allocate(root, allocated);
		assets(root);
	}
	if (jobs.length) await Promise.all(jobs);

	type Item = DirectItem;
	function lower(node: Node, gap = 0, grow?: number): Item | undefined {
		let body: object;
		if (node instanceof Text || node instanceof RichTextFlow) {
			if (node.constructor !== Text && node.constructor !== RichTextFlow)
				return;
			const size = node.settings.fontSize ?? renderer.fontSize;
			const label = node instanceof Text && size > 0 && compactLabel(node);
			if (label) {
				body = {
					label: [
						label,
						size,
						node.settings.lineHeight ?? renderer.lineHeight,
						node.settings.fontWeight === 'bold',
					],
				};
			} else {
				const text = directText(node, renderer, lower);
				if (!text) return;
				body = { text };
			}
		} else if (node instanceof Row || node instanceof GridBase) {
			const grid = directGrid(
				node,
				renderer,
				lower,
				(settings) => paint.get(settings),
				allocated.get(node),
			);
			if (!grid) return;
			body = { grid };
		} else if (
			node instanceof Column &&
			(node.constructor === Column || node.constructor === Page)
		) {
			const column = sequence(node.layoutChildren, node);
			if (!column) return;
			body = { column };
		} else if (
			node instanceof Image &&
			(node.constructor === Image || node.constructor === Svg)
		) {
			body = node.measurementOnly ? { column: [] } : { image: art.get(node) };
		} else if (node.constructor === Node) body = { column: [] };
		else return;
		const item: DirectItem = box(node, body, gap, grow);
		if (
			node instanceof Column &&
			item.height !== undefined &&
			item.width !== undefined &&
			node.layoutChildren.some((child) => child.settings.flexGrow) &&
			node.layoutChildren.every(
				(child) =>
					child.fixedHeight < 0 &&
					!child.minHeight &&
					(child instanceof Text || child instanceof Row) &&
					!child.settings.href &&
					!child.settings.backgroundImage,
			)
		)
			item.flex = true;
		placements?.set(node, item);
		return item;
	}

	function box(node: Node, body: object, gap: number, grow?: number) {
		const s = node.settings;
		const { left, top, right, bottom } = node.insets;
		const b = node.borders;
		const radii = borderRadii(s);
		const align =
			node.parent instanceof Column
				? alignment(node.parent.settings.alignItems, s.alignSelf)
				: undefined;
		const height =
			allocated.get(node) ??
			(node instanceof Image && node.measurementOnly
				? node.height
				: node.fixedHeight >= 0 && !grow
					? node.fixedHeight
					: undefined);
		const minimum =
			height === undefined && (!(node instanceof Row) || node.wraps.length)
				? Math.max(0, node.minHeight - node.totalInsetY)
				: 0;
		const width =
			s.width === 'fit-content' && s.maxWidth === undefined
				? undefined
				: node.width;
		// Keep ordinary flow boxes small: JSON.stringify visits undefined keys too.
		const item: DirectItem = { body, width };
		if (node instanceof Text) {
			const limit = directLimit(node, renderer);
			if (limit) item.limit = limit;
		}
		if (gap) item.gap = gap;
		if (height !== undefined) item.height = height;
		if (minimum) item.minimum = minimum;
		if (grow) item.grow = grow;
		if (!node.splittable || height !== undefined || grow)
			item.unbreakable = true;
		if (node.breakAfter === 'avoid') item.sticky = true;
		if (align === 'center' || align === 'end') item.align = align;
		else if (
			!renderer.usesLatinDirection &&
			(node instanceof GridBase || node.parent instanceof Column)
		)
			item.align = 'start';
		if (left || top || right || bottom) item.inset = [left, top, right, bottom];
		if (b.left || b.top || b.right || b.bottom)
			item.borders = [b.left, b.top, b.right, b.bottom].map(
				(edge) => edge && [edge.width, rgba([...edge.color, edge.opacity])],
			);
		if (radii.some(Boolean)) item.radii = radii;
		if (s.backgroundColor) item.fill = rgba(s.backgroundColor);
		if (s.backgroundImage) item.background = paint.get(s);
		if (s.id != null && (!(node instanceof Text) || node.settings.headingLevel))
			item.id = s.id;
		if (!node.measurementOnly && s.href)
			item.href = parseLink(s.href) ?? undefined;
		return item;
	}

	function sequence(
		nodes: readonly Node[],
		parent?: Column,
	): Item[] | undefined {
		const result: Item[] = [];
		const bounded =
			parent &&
			(parent.fixedHeight >= 0 ||
				allocated.has(parent) ||
				parent.settings.fillLastPage);
		const flex = bounded && nodes.some((node) => node.settings.flexGrow);
		const auto =
			bounded &&
			!flex &&
			nodes.some((node) => node.settings.marginTop === 'auto');
		const justify = bounded && !flex && !auto && parent.settings.justifyContent;
		const space = { body: { space: 1 } };
		if (justify === 'center' || justify === 'end') result.push(space);
		let previous: Node | undefined;
		for (const [i, node] of nodes.entries()) {
			if (node instanceof PageBreak) {
				if (parent || result.length || !node.skipIfEmpty)
					result.push({ body: { break: node.skipIfEmpty } });
				previous = undefined;
				continue;
			}
			if (node.emptyFlowBox && !node.hasFlowBreak) continue;
			const gap = previous
				? flowGap(node, previous) +
					(parent?.settings.rowGap ?? parent?.settings.gap ?? 0)
				: 0;
			if (node instanceof Column && node.hasFlowBreak) {
				const parts = sequence(node.layoutChildren, node);
				if (!parts) return;
				// Page breaks must escape every enclosing block. Repeat its paint
				// and padding on each fragment but keep a single link destination.
				let column: Item[] = [];
				let first = true;
				const flush = () => {
					if (!column.length) return;
					const fragment = box(node, { column }, first ? gap : 0);
					if (!first) fragment.id = undefined;
					result.push(fragment);
					first = false;
					column = [];
				};
				for (const part of parts) {
					if ('break' in part.body) {
						flush();
						if (parent || result.length || !part.body.break) result.push(part);
					} else column.push(part);
				}
				previous = column.length ? node : undefined;
				flush();
				continue;
			} else {
				if (
					(auto && node.settings.marginTop === 'auto') ||
					(previous && justify === 'space-between')
				)
					result.push(space);
				const fill =
					!parent &&
					last &&
					i === nodes.length - 1 &&
					node.settings.fillLastPage;
				const item = lower(
					node,
					gap,
					fill ? 1 : flex ? node.settings.flexGrow || undefined : undefined,
				);
				if (!item) return;
				result.push(item);
			}
			previous = node;
		}
		if (justify === 'center') result.push(space);
		return result;
	}
	return sequence(roots);
}
