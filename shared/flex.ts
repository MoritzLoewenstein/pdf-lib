import { LayoutFitError } from './layout-diagnostics.ts';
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
export function applyColumnBasis(node: Item) {
	if (node.settings.flexBasis) {
		node.fixedHeight = -1;
		node.minHeight = Math.max(node.minHeight, node.settings.flexBasis);
	}
}

export function prepareColumn(
	nodes: Item[],
	width: number,
	align: ColumnSettings['alignItems'],
) {
	return Promise.all(
		nodes.map((node) => {
			if (alignment(align, node.settings.alignSelf) === 'stretch')
				node.settings.width = Math.min(width, node.maxWidth);
			return node.prepareForRender();
		}),
	);
}

// Resolve widths before wrapping text or preparing nested layouts. Only intrinsic
// siblings need a first pass; the common fixed-width path stays parallel.
export async function prepareRow<N extends Item>(
	nodes: N[],
	width: number,
	settings: Resolved<RowSettings, 'columnGap'>,
	Spacer: abstract new (...args: never[]) => N,
	fitItems?: (items: N[]) => Promise<void>,
) {
	if (
		!nodes.some(({ settings: s }) => s.flexGrow || s.flexBasis !== undefined)
	) {
		await Promise.all(nodes.map((node) => node.prepareForRender()));
		return;
	}
	const gap = settings.columnGap;
	const fixed: Promise<void>[] = [];
	const intrinsic: N[] = [];
	for (const node of nodes) {
		const s = node.settings;
		if (s.flexGrow || s.flexBasis !== undefined) {
			s.flexBasis ??= typeof s.width === 'number' ? s.width : 0;
			s.width = Math.min(s.flexBasis, node.maxWidth);
		} else {
			fixed.push(node.prepareForRender());
			if (s.width === 'fit-content') intrinsic.push(node);
		}
	}
	if (fixed.length) await Promise.all(fixed);
	if (intrinsic.length && fitItems) await fitItems(intrinsic);
	const bases = nodes.map((n) =>
		n.settings.flexBasis === undefined
			? n.width
			: Math.min(n.settings.flexBasis, n.maxWidth),
	);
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
				const room = node.maxWidth - Math.min(s.flexBasis ?? 0, node.maxWidth);
				if (room > unit * (s.flexGrow ?? 0)) return true;
				free -= room;
				s.width = node.maxWidth;
				return false;
			});
			if (remaining.length === growing.length) {
				for (const { settings: s } of growing)
					s.width = (s.flexBasis ?? 0) + unit * (s.flexGrow ?? 0);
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
}

export function offset(align: string | undefined, space: number) {
	return align === 'center' ? space / 2 : align === 'flex-end' ? space : 0;
}
