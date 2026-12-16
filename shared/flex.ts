import { LayoutFitError } from './layout-diagnostics.ts';
import { relativePoints } from './length.ts';
import { alignment, type Resolved } from './node-settings.ts';
import type { ColumnSettings, RowSettings } from './types.ts';

type Item = {
	fixedHeight: number;
	minHeight: number;
	settings: Resolved;
	readonly width: number;
	readonly maxWidth: number;
	readonly innerWidth: number;
	prepareForRender(): Promise<void>;
};

// Resolve before inspection so a replaced fixed height doesn't prevent page breaks.
export function applyColumnBasis(
	node: Item,
	parent: Item & { totalInsetY: number },
) {
	const basis = node.settings.flexBasis;
	if (!basis) return;
	const height =
		typeof basis === 'number'
			? basis
			: relativePoints(
					basis,
					Math.max(0, parent.fixedHeight - parent.totalInsetY),
				);
	if (height > 0) {
		node.fixedHeight = -1;
		node.minHeight = Math.max(node.minHeight, height);
	}
}

// Percentage children need a definite containing width. Keep the available
// width in that case rather than repeatedly shrinking their reference box.
async function fitContainer<N extends Item>(
	parent: Item,
	nodes: N[],
	fitItems?: (items: N[]) => Promise<void>,
	row?: Resolved<RowSettings, 'columnGap'>,
) {
	const width = parent.width;
	if (
		nodes.some(
			({ settings: s }) =>
				s.width === undefined ||
				(typeof s.width === 'string' && s.width.endsWith('%')) ||
				typeof s.maxWidth === 'string',
		)
	) {
		parent.settings.width = width;
		return;
	}
	const limit = parent.innerWidth;
	const inset = width - limit;
	if (fitItems) {
		const intrinsic = nodes.filter((n) => n.settings.width === 'fit-content');
		if (intrinsic.length) await fitItems(intrinsic);
	}
	let widest = 0;
	let line = 0;
	for (let i = 0; i < nodes.length; i++) {
		const childWidth = nodes[i].width;
		const next = line + (i && row ? row.columnGap : 0) + childWidth;
		line =
			!row || (row.flexWrap === 'wrap' && next > limit + 1e-8)
				? childWidth
				: next;
		widest = Math.max(widest, line);
	}
	parent.settings.width = Math.min(limit, widest) + inset;
}

export async function prepareColumn<N extends Item>(
	nodes: N[],
	parent: Item,
	align: ColumnSettings['alignItems'],
	fitItems?: (items: N[]) => Promise<void>,
) {
	const fit = parent.settings.width === 'fit-content';
	const width = parent.innerWidth;
	await Promise.all(
		nodes.map((node) => {
			if (!fit && alignment(align, node.settings.alignSelf) === 'stretch')
				node.settings.width = Math.min(width, node.maxWidth);
			return node.prepareForRender();
		}),
	);
	if (fit) {
		await fitContainer(parent, nodes, fitItems);
		await Promise.all(
			nodes.map(async (node) => {
				if (alignment(align, node.settings.alignSelf) !== 'stretch') return;
				const target = Math.min(parent.innerWidth, node.maxWidth);
				if (node.settings.width === target) return;
				node.settings.width = target;
				await node.prepareForRender();
			}),
		);
	}
}

// Resolve widths before wrapping text or preparing nested layouts. Only intrinsic
// siblings need a first pass; the common fixed-width path stays parallel.
export async function prepareRow<N extends Item>(
	nodes: N[],
	parent: Item,
	settings: Resolved<RowSettings, 'columnGap'>,
	Spacer: abstract new (...args: never[]) => N,
	fitItems?: (items: N[]) => Promise<void>,
) {
	const fit = settings.width === 'fit-content';
	if (
		!nodes.some(
			({ settings: s }) =>
				s.flexGrow || s.flexBasis !== undefined || s.width === undefined,
		)
	) {
		await Promise.all(nodes.map((node) => node.prepareForRender()));
		if (fit) await fitContainer(parent, nodes, fitItems, settings);
		return;
	}
	const width = parent.innerWidth;
	const gap = settings.columnGap;
	const fixed: Promise<void>[] = [];
	const intrinsic: N[] = [];
	for (const node of nodes) {
		const s = node.settings;
		if (s.width === undefined && s.flexBasis === undefined) s.flexGrow ??= 1;
		if (s.flexGrow || s.flexBasis !== undefined) {
			if (fit && (s.flexGrow || typeof s.flexBasis === 'string'))
				settings.width = parent.width;
			const basis =
				s.flexBasis ??
				(s.width === 'auto' || s.width === 'fit-content' ? 0 : (s.width ?? 0));
			s.flexBasis = relativePoints(basis, width);
			s.width = Math.min(s.flexBasis, node.maxWidth);
		} else {
			fixed.push(node.prepareForRender());
			if (s.width === 'fit-content') intrinsic.push(node);
		}
	}
	if (fixed.length) await Promise.all(fixed);
	if (intrinsic.length && fitItems) {
		const labels = intrinsic.filter((n) => n.settings.width === 'fit-content');
		if (labels.length) await fitItems(labels);
	}
	const bases = nodes.map((n) => n.width);
	for (let start = 0; start < nodes.length; ) {
		let end = start + 1;
		let free = width - bases[start];
		while (
			end < nodes.length &&
			(settings.flexWrap !== 'wrap' || bases[end] + gap <= free + 1e-8)
		) {
			free -= bases[end++] + gap;
		}
		let growing = nodes.slice(start, end).filter((n) => n.settings.flexGrow);
		// Freeze capped items and distribute their excess among the others.
		while (free > 0 && growing.length) {
			const unit =
				free / growing.reduce((sum, n) => sum + (n.settings.flexGrow ?? 0), 0);
			const remaining = growing.filter((node) => {
				const s = node.settings;
				const cap = node.maxWidth;
				const room = cap - node.width;
				if (room > unit * (s.flexGrow ?? 0)) return true;
				free -= room;
				s.width = cap;
				return false;
			});
			if (remaining.length === growing.length) {
				for (const node of growing)
					node.settings.width =
						node.width + unit * (node.settings.flexGrow ?? 0);
				break;
			}
			growing = remaining;
		}
		start = end;
	}
	await Promise.all(
		nodes.map(async (node) => {
			if (node.settings.flexBasis === undefined) return;
			if (node.innerWidth <= 0 && node.constructor !== Spacer)
				throw new LayoutFitError(
					`No width remains for ${node.constructor.name} in this row. Reduce the other widths or gaps.`,
					'horizontal-overflow',
				);
			await node.prepareForRender();
		}),
	);
	if (settings.width === 'fit-content')
		await fitContainer(parent, nodes, fitItems, settings);
}

export function offset(align: string | undefined, space: number) {
	return align === 'center' ? space / 2 : align === 'end' ? space : 0;
}
