import { borderRadii } from '../shared/borders.ts';
import { alignment } from '../shared/node-settings.ts';
import type { BackgroundSettings } from '../shared/types.ts';
import { convertColor, parseLink } from '../shared/util.ts';
import { directGrid } from './direct-grid.ts';
import { directBackground, directImage } from './direct-image.ts';
import { directLimit } from './direct-limit.ts';
import { directText } from './direct-text.ts';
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
	height?: number;
	width?: number;
	gap?: number;
	grow?: number;
	href?: string;
};

// Choose the backend before preparing rows: fitting a row mutates its tracks.
// Stretched fragments and asymmetric corners need the source renderer's
// per-fragment paint and hit regions, not a single Typst block stroke.
export function needsSource(node: Node): boolean {
	const s = node.settings;
	const radii = borderRadii(s);
	if (
		radii.some((r) => r !== radii[0]) ||
		Object.values(node.borders).some(
			(edge) => edge?.width !== node.borders.top?.width,
		)
	)
		return true;
	if (
		node instanceof Row &&
		(node.settings.flexWrap === 'wrap' ||
			node.nodes.some(
				(child) => node.needsCellHeight(child) && child.fixedHeight < 0,
			))
	)
		return true;
	if (
		node instanceof Text &&
		(node.settings.fontSize === 0 ||
			(node.settings.writingMode === 'sideways-lr' &&
				(node.settings.linkFactory || node.settings.pageParts)) ||
			(node.settings.pageParts && node.settings.textBoxTrim))
	)
		return true;
	if (
		node instanceof Column &&
		((node.minHeight && node.needsHeight) ||
			node.layoutChildren.some(
				(child) => child instanceof Image && child.settings.flexGrow,
			))
	)
		return true;
	return false;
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
	function assets(node: Node) {
		if (node.measurementOnly) return;
		if (node instanceof Image)
			jobs.push(
				directImage(node, renderer).then((image) => {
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
	for (const root of roots) assets(root);
	if (jobs.length) await Promise.all(jobs);

	type Item = DirectItem;
	function lower(node: Node, gap = 0, grow?: number): Item | undefined {
		let body: object;
		if (node instanceof Text || node instanceof RichTextFlow) {
			if (node.constructor !== Text && node.constructor !== RichTextFlow)
				return;
			const text = directText(node, renderer, lower);
			if (!text) return;
			body = { text };
		} else if (node instanceof Row || node instanceof GridBase) {
			const grid = directGrid(node, renderer, lower, (settings) =>
				paint.get(settings),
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
		const item = box(node, body, gap, grow);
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
			node instanceof Image && node.measurementOnly
				? node.height
				: node.fixedHeight >= 0 && !grow
					? node.fixedHeight
					: undefined;
		const minimum =
			height === undefined && !(node instanceof Row)
				? Math.max(0, node.minHeight - node.totalInsetY)
				: 0;
		return {
			body,
			limit: node instanceof Text ? directLimit(node, renderer) : undefined,
			gap: gap || undefined,
			width:
				s.width === 'fit-content'
					? s.maxWidth === undefined
						? undefined
						: node.width
					: node.width,
			height,
			minimum: minimum || undefined,
			grow,
			unbreakable:
				!node.splittable || height !== undefined || !!grow || undefined,
			sticky: node.breakAfter === 'avoid' || undefined,
			align:
				align === 'center' || align === 'end'
					? align
					: !renderer.usesLatinDirection &&
							(node instanceof GridBase || node.parent instanceof Column)
						? 'start'
						: undefined,
			inset:
				left || top || right || bottom ? [left, top, right, bottom] : undefined,
			borders:
				b.left || b.top || b.right || b.bottom
					? [b.left, b.top, b.right, b.bottom].map(
							(edge) =>
								edge && [edge.width, rgba([...edge.color, edge.opacity])],
						)
					: undefined,
			radii: radii.some(Boolean) ? radii : undefined,
			fill: s.backgroundColor ? rgba(s.backgroundColor) : undefined,
			background: paint.get(s),
			id:
				node instanceof Text && !node.settings.headingLevel
					? undefined
					: (s.id ?? undefined),
			href: node.measurementOnly ? undefined : (parseLink(s.href) ?? undefined),
		};
	}

	function sequence(
		nodes: readonly Node[],
		parent?: Column,
	): Item[] | undefined {
		const result: Item[] = [];
		const bounded =
			parent && (parent.fixedHeight >= 0 || parent.settings.fillLastPage);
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
