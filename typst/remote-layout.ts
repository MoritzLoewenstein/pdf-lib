import { positionFractions } from '../shared/image-size.ts';
import { isPlainCell } from '../shared/table.ts';
import type { Width } from './computations.ts';
import { quoted } from './delta-to-typst.ts';
import { Column, Image, Node, Row, Svg, Text, typstInset } from './nodes.ts';
import { relativeWidth } from './remote-flex.ts';
import { GridBase } from './table.ts';
export function sourceWidth(
	item: Node,
	available: string,
	stretch = false,
): string {
	if (item instanceof GridLayout) return item.sourceWidth(available);
	if (item instanceof Image) {
		if (!item.dynamicWidth) return `${item.width}pt`;
		if (item.settings.width === 'auto' && !stretch)
			return `calc.min(${item.width}pt, ${relativeWidth(item.settings.maxWidth ?? item.renderer.contentWidth, available)})`;
	}
	const s = item.settings;
	const cap = relativeWidth(
		s.maxWidth ?? item.renderer.contentWidth,
		available,
	);
	const limit = `calc.min(${available}, ${cap})`;
	if (stretch) return limit;
	if (s.width !== 'fit-content')
		return `calc.min(${relativeWidth(s.width, available)}, ${cap})`;
	if (item instanceof Text) {
		const width =
			labelSize(item)?.points('width') ??
			`measure(block(inset: ${typstInset(item.insets)})[${item.textLayout()}]).width`;
		return `calc.min(${limit}, ${width})`;
	}
	const inset = item.insets.left + item.insets.right;
	if (!(item instanceof Row || item instanceof Column)) return limit;
	if (
		item.layoutChildren.some(
			({ settings: child }) =>
				typeof child.maxWidth === 'string' ||
				(item instanceof Row &&
					(child.flexGrow || typeof child.flexBasis === 'string')) ||
				(!(item instanceof Row && child.flexBasis !== undefined) &&
					(child.width === undefined ||
						(typeof child.width === 'string' && child.width.endsWith('%')))),
		)
	)
		return limit;
	const widest =
		item instanceof Row
			? `${sourceLines(item, 'inner')}.map(line => line.used)`
			: `(${item.layoutChildren.map((n) => sourceWidth(n, 'inner')).join(', ')},)`;
	return item.layoutChildren.length
		? `{ let inner = ${limit} - ${inset}pt; calc.min(inner, calc.max(..${widest})) + ${inset}pt }`
		: `${inset}pt`;
}
/** @internal Only a single zero-basis grower has a width expressible as a simple remainder. */
function remainingTrack(row: Row, child: Column): Width | undefined {
	if (
		row.dynamicWidth ||
		row.settings.flexWrap === 'wrap' ||
		!child.settings.flexGrow ||
		child.settings.flexBasis ||
		(child.settings.width !== undefined && child.settings.width !== 'auto')
	)
		return;
	const widths: Width[] = [];
	for (const node of row.nodes) {
		if (node === child) continue;
		if (node.settings.flexGrow || node.settings.flexBasis !== undefined) return;
		if (node.settings.width === 'fit-content' && node instanceof Text) {
			const size = labelSize(node);
			if (!size) return;
			widths.push({
				min: [Math.min(row.innerWidth, node.maxWidth), size.width],
			});
		} else if (typeof node.settings.width === 'number') widths.push(node.width);
		else return;
	}
	const free: Width = {
		sub: [row.innerWidth, row.settings.columnGap * widths.length, ...widths],
	};
	return {
		sub: [
			{ min: [child.maxWidth, free] },
			child.insets.left + child.insets.right,
		],
	};
}
function sourceLines(row: Row, width: string) {
	const items = row.nodes.map((node) => {
		const s = node.settings;
		const flex = s.flexGrow || s.flexBasis !== undefined;
		const cap = relativeWidth(s.maxWidth ?? row.renderer.contentWidth, width);
		const basis =
			s.flexBasis ??
			(s.width === 'auto' || s.width === 'fit-content' ? 0 : (s.width ?? 0));
		const base = flex
			? `calc.min(${relativeWidth(basis, width)}, ${cap})`
			: sourceWidth(node, width);
		const inset =
			flex && node.constructor !== Node
				? node.insets.left + node.insets.right
				: -1;
		return `(base: ${base}, grow: ${s.flexGrow ?? 0}, cap: ${cap}, inset: ${inset}pt)`;
	});
	return `pdf-lib-lines((${items.join(', ')},), ${width}, ${row.settings.columnGap}pt, ${row.settings.flexWrap === 'wrap'})`;
}
export function rowSource(
	row: Row,
	cells: string[],
	bounded: boolean,
	checkFit: boolean,
	links: boolean,
	allocation?: string,
) {
	const { columnGap, rowGap, justifyContent } = row.settings;
	const minimum =
		bounded && !allocation ? 0 : Math.max(0, row.minHeight - row.totalInsetY);
	const fixed = allocation ? `${allocation} != auto` : bounded;
	let fit = 'none';
	if (checkFit && row.remoteFit) {
		let bottom = row.insets.bottom;
		let inset = row.totalInsetY;
		for (let parent = row.parent; parent; parent = parent.parent) {
			bottom += parent.insets.bottom;
			inset += parent.totalInsetY;
		}
		fit = `(cells: (${row.remoteFit.join(', ')},), width: region.width, bottom: ${row.renderer.pageHeight - bottom}pt - below, height: ${row.renderer.pageHeight - inset}pt - above - below, links: ${links})`;
	}
	return `#layout(region => pdf-lib-row(${sourceLines(row, 'region.width')}, (${cells.map((cell) => `(track, split-row, row-height) => ${cell}`).join(', ')},), ${columnGap}pt, ${rowGap}pt, ${quoted(justifyContent ?? 'space-between')}, ${minimum}pt, ${fixed}, ${fit}))`;
}
/** @internal Page fields and styled spans need their final Typst context. */
export function labelSize(label: Text, constrained = false) {
	const { labels } = label.renderer;
	const s = label.settings;
	if (
		!labels ||
		s.pageParts ||
		s.linkFactory ||
		s.textAlign !== 'left' ||
		!label.simpleParagraph ||
		/[\r\n\u2028\u2029]/.test(label.simpleParagraph)
	)
		return;
	if (!constrained) return labels.measure(label.simpleParagraph, s);
	if (label.minHeight) return;
	if (label.dynamicWidth || label.parent?.dynamicWidth) {
		if (
			!(label.parent instanceof Column && label.parent.parent instanceof Row) ||
			typeof s.maxWidth === 'string' ||
			(s.width !== '100%' && s.width !== 'fit-content')
		)
			return;
		const available = remainingTrack(label.parent.parent, label.parent);
		if (available === undefined) return;
		const cap: Width = { min: [label.maxWidth, available] };
		return labels.measure(
			label.simpleParagraph,
			s,
			s.width === 'fit-content'
				? { min: [cap, labels.measure(label.simpleParagraph, s).width] }
				: cap,
		);
	}
	if (s.width !== 'fit-content')
		return labels.measure(label.simpleParagraph, s, label.innerWidth);
	const cap = Math.min(
		label.maxWidth,
		label.parent?.innerWidth ??
			label.measurementWidth ??
			label.renderer.contentWidth,
	);
	if (label.canUseNaturalWidth)
		return labels.measure(label.simpleParagraph, s, cap);
	return labels.measure(label.simpleParagraph, s, {
		min: [cap, labels.measure(label.simpleParagraph, s).width],
	});
}
export async function imageSource(
	item: Image,
	source: string,
	natural: { width: number; height: number } | undefined,
	height: number,
	allocation?: string,
) {
	const r = item.renderer;
	const inset = item.insets.left + item.insets.right;
	const { objectFit, objectPosition, maxHeight, alt } = item.settings;
	const ratio = natural ? natural.width / natural.height : 1;
	const base = item.settings.height === 'auto' ? `w / ${ratio}` : `${height}pt`;
	const target =
		allocation && objectFit
			? `if ${allocation} == auto { ${base} } else { ${allocation} - ${item.totalInsetY}pt }`
			: base;
	const viewport =
		maxHeight === undefined
			? target
			: `calc.min(${maxHeight - item.totalInsetY}pt, ${target})`;
	const setup = `let w = track - ${inset}pt; let h = calc.max(${item.minHeight - item.totalInsetY}pt, ${viewport})`;
	if (!objectFit || objectFit === 'fill') {
		const fit = item instanceof Svg && !objectFit ? 'contain' : 'stretch';
		return `#{${setup}; [${await r.image(source, 'w', 'h', fit, alt)}]}`;
	}
	const { px, py } = positionFractions(objectPosition);
	const fitHeight = {
		contain: `calc.min(h, w / ${ratio})`,
		cover: `calc.max(h, w / ${ratio})`,
		none: `${natural?.height}pt`,
		'scale-down': `calc.min(h, w / ${ratio}, ${natural?.height}pt)`,
	}[objectFit];
	const image = await r.image(source, 'iw', 'ih', 'stretch', alt);
	return `#{${setup}; let ih = ${fitHeight}; let iw = ih * ${ratio}; block(width: w, height: h, clip: iw > w or ih > h)[#place(top + left, dx: (w - iw) * ${px}, dy: (h - ih) * ${py})[${image}]]}`;
}
export class GridLayout extends GridBase {
	sourceWidth(available: string) {
		const { width, maxWidth, fractionSum } = this.tracks;
		if (!fractionSum) return `${this.width}pt`;
		return `calc.min(${available}, ${relativeWidth(width, available)}, ${relativeWidth(maxWidth, available)})`;
	}
	protected checkCell(value: string, track: number, i: number, j: number) {
		const { renderer } = this;
		const cell = this.tracks.cellRows[i][j];
		const { child, content } = cell;
		const padding =
			child === undefined ? undefined : this.stacks[child]?.padding;
		const height =
			track -
			cell.inset.top -
			cell.inset.bottom -
			(padding ? padding.top + padding.bottom : 0);
		const width =
			this.cellWidths[i][j] - (padding ? padding.left + padding.right : 0);
		const measured =
			renderer.labels &&
			!this.dynamicWidth &&
			child === undefined &&
			isPlainCell(content) &&
			renderer.paragraphFont().bundledBase
				? renderer.labels.measure(content, {}, width).points('height')
				: `measure(body, width: ${this.dynamicWidth ? 'region.width' : `${width}pt`}).height`;
		return `#layout(region => { let body = [${value}]; assert(${measured} <= ${height + 0.01}pt, message: "${this.element} row ${i + 1}, cell ${j + 1} exceeds track height"); body })`;
	}
}
