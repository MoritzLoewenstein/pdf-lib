import { positionFractions } from '../shared/image-size.ts';
import { alignment } from '../shared/node-settings.ts';
import { isPlainCell } from '../shared/table.ts';
import type { Width } from './computations.ts';
import { quoted } from './delta-to-typst.ts';
import { Column, Image, Node, Row, Svg, Text, typstInset } from './nodes.ts';
import { relativeWidth } from './remote-flex.ts';
import { GridBase, type Track } from './table.ts';

// A lone left-aligned label can wrap against the row itself. Measure at that
// same width so vertical flex also gets the right basis for multi-line labels.
export function flexLabelHeight(row: Row) {
	const [label] = row.nodes;
	if (
		!row.settings.flexGrow ||
		!(row.parent instanceof Column) ||
		row.parent.fixedHeight < 0 ||
		row.dynamicWidth ||
		row.settings.width === 'fit-content' ||
		row.minHeight ||
		row.fixedHeight >= 0 ||
		row.settings.justifyContent === 'center' ||
		row.settings.justifyContent === 'end' ||
		row.nodes.length !== 1 ||
		!(label instanceof Text) ||
		!label.plainText ||
		label.fontBox === undefined ||
		label.settings.textAlign !== 'left' ||
		label.settings.width !== 'fit-content' ||
		label.settings.flexBasis !== undefined ||
		label.settings.flexGrow ||
		label.maxWidth < row.innerWidth ||
		row.innerWidth <= 0
	)
		return;
	const text = label.plainLabel;
	if (!text) return;
	const height = row.renderer.labels
		?.measure(text, label.settings, row.innerWidth)
		.points('height');
	if (height)
		return row.totalInsetY ? `(${height} + ${row.totalInsetY}pt)` : height;
}

// One uncapped zero-basis grower takes exactly the space left by its siblings.
// Absolute tracks also let a plain column omit the surrounding width block.
export function textGrid(row: Row) {
	const { columnGap, flexWrap, width } = row.settings;
	if (
		row.dynamicWidth ||
		width === 'fit-content' ||
		flexWrap === 'wrap' ||
		!row.splittable ||
		row.minHeight ||
		row.nodes.length < 2 ||
		(row.parent && !(row.parent instanceof Column)) ||
		row.settings.flexGrow ||
		row.settings.fillLastPage ||
		!row.nodes.every(
			(node): node is Text =>
				node instanceof Text &&
				node.plainText &&
				node.splittable &&
				node.compactParagraph &&
				alignment(row.settings.alignItems, node.settings.alignSelf) ===
					'stretch',
		)
	)
		return;
	const grower = row.nodes.findIndex((node) => node.settings.flexGrow);
	if (grower < 0) return;
	const grow = row.nodes[grower];
	if (
		row.nodes.some(
			(node, i) =>
				i !== grower &&
				(node.settings.flexGrow || node.settings.flexBasis !== undefined),
		) ||
		grow.settings.flexBasis ||
		grow.maxWidth < row.innerWidth ||
		(grow.settings.flexBasis === undefined &&
			grow.settings.width !== 'fit-content')
	)
		return;
	const tracks: string[] = [];
	const definitions: string[] = [];
	let remaining = `${row.innerWidth - (row.nodes.length - 1) * columnGap}pt`;
	for (const [i, node] of row.nodes.entries()) {
		if (i === grower) {
			tracks.push('free');
			continue;
		}
		if (node.settings.width === 'fit-content') {
			const size = labelSize(node);
			if (!size) return;
			definitions.push(
				`#let w${i} = calc.min(${Math.min(row.innerWidth, node.maxWidth)}pt, ${size.points('width')})`,
			);
			tracks.push(`w${i}`);
		} else if (typeof node.settings.width === 'number')
			tracks.push(`${node.width}pt`);
		else return;
		remaining += ` - ${tracks[i]}`;
	}
	const cells = row.nodes.map(
		(node) => `[${node.textLayout(node.lines, 'inline')}]`,
	);
	return `#[#set text(costs: (widow: 0%, orphan: 0%))
#set par(leading: 0pt)
${definitions.join('\n')}
#let free = ${remaining}
#assert(free > 0pt, message: "No width remains for flex item ${grower + 1}")
#grid(columns: (${tracks.join(', ')}), column-gutter: ${columnGap}pt, ${cells.join(', ')})]`;
}

// A cell is indivisible. With a definite containing width we can decide once,
// before layout, whether its labels need a wrapping grid or just a stack.
export function cellStack(row: Row) {
	const { labels } = row.renderer;
	const column = row.parent;
	const s = row.settings;
	if (
		!labels ||
		!(column instanceof Column) ||
		column.dynamicWidth ||
		!(column.parent?.parent instanceof GridBase) ||
		column.settings.alignItems ||
		column.needsHeight ||
		s.width !== 'fit-content' ||
		s.flexWrap === 'wrap' ||
		s.alignSelf ||
		s.href ||
		s.backgroundColor ||
		row.fixedHeight >= 0 ||
		row.minHeight ||
		row.flowMarginBottom ||
		row.breakAfter !== 'auto' ||
		typstInset(row.insets) !== '0pt' ||
		row.borderFrame() ||
		!row.nodes.length ||
		row.innerWidth <= 0
	)
		return;
	const sizes: string[] = [];
	const indices: number[] = [];
	const items: string[] = [];
	for (const node of row.nodes) {
		const align = alignment(s.alignItems, node.settings.alignSelf);
		if (
			!(node instanceof Text) ||
			!node.plainText ||
			!node.compactParagraph ||
			node.settings.width !== 'fit-content' ||
			node.settings.flexGrow ||
			node.settings.flexBasis !== undefined ||
			node.maxWidth < row.innerWidth ||
			(align !== 'start' && align !== 'stretch')
		)
			return;
		const measured = labelSize(node);
		if (!measured) return;
		const { ref, index } = measured.width;
		sizes.push(`pdf-lib-computed.${ref}.at(i${indices.length})`);
		indices.push(index);
		items.push(`[${node.textLayout(node.lines, 'inline')}]`);
	}
	const gap = `${s.columnGap}pt`;
	// Share the width, gap and font groups across cards with different labels.
	const fn = `(${indices.map((_, i) => `i${i}`).join(',')}) = fit(${row.innerWidth}pt, ${gap}, (${sizes.join(',')},))`;
	let name = labels.stackFunctions.get(fn);
	if (!name) {
		name = `f${labels.stackFunctions.size}`;
		labels.stackFunctions.set(fn, name);
	}
	const expression = `${name}(${indices.join(',')})`;
	let index = labels.stacks.get(expression);
	if (index === undefined) {
		index = labels.stacks.size;
		labels.stacks.set(expression, index);
	}
	return {
		index,
		source: `#pdf-lib-stack(${index}, ${gap}, (${items.join(',')},))`,
	};
}

// A length is the single-line height. Otherwise keep the capped tracks for
// the wrapping grid and leave the enclosing row's height automatic.
export function gridSource(labels: import('./computations.ts').LabelBatch) {
	const { stacks, stackFunctions, rowFunctions, cellWidths } = labels;
	// Like local cellMeasurement, probe just beyond the edge because Typst
	// clamps overfull lines. Keep the original width for wrapping and height.
	let checks = '';
	for (const [width, texts] of cellWidths) {
		const indices = [...texts].map(
			(text) => labels.measure(text, {}, width + 0.05).width,
		);
		checks += `#assert((${indices.map((x) => x.index).join(',')},).all(i => pdf-lib-computed.${indices[0].ref}.at(i).width <= ${width + 0.01}), message: "horizontal-overflow: table cell")\n`;
	}
	const rows =
		checks +
		[...rowFunctions]
			.map(([body, name]) => `#let ${name}(r) = ${body}\n`)
			.join('');
	if (!stacks.size) return rows;
	return `${rows}#let pdf-lib-stacks = {
  let fit(limit, gap, sizes) = {
    let widths = sizes.map(s => s.width * 1pt)
    if widths.sum() + gap * (sizes.len() - 1) <= limit {
      calc.max(..sizes.map(s => s.height)) * 1pt
    } else { widths.map(w => calc.min(limit, w)) }
  }
  ${[...stackFunctions].map(([fn, name]) => `let ${name}${fn}`).join('\n  ')}
  (${[...stacks.keys()].join(',')},)
}
#let pdf-lib-stack(index, gap, items) = {
  let size = pdf-lib-stacks.at(index)
  if type(size) == array { grid(columns: size, column-gutter: gap, ..items) }
  else { stack(dir: ltr, spacing: gap, ..items) }
}
#let pdf-lib-track(cells) = {
  let height = 0pt
  for cell in cells {
    let total = cell.first()
    for index in cell.slice(1) {
      let size = pdf-lib-stacks.at(index)
      if type(size) == array { return auto }
      total += size
    }
    height = calc.max(height, total)
  }
  height
}
`;
}

// Without growth or wrapping, a fitted row's natural width is just the sum
// of the capped labels and gaps. No packing pass is needed at either width.
function labelTracks(row: Row, width: string) {
	if (
		row.settings.flexWrap === 'wrap' ||
		!row.nodes.length ||
		!row.nodes.every(
			(node) =>
				node instanceof Text &&
				node.plainText &&
				node.settings.width === 'fit-content' &&
				!node.settings.flexGrow &&
				node.settings.flexBasis === undefined &&
				typeof node.settings.maxWidth !== 'string' &&
				!node.settings.pageParts,
		)
	)
		return;
	const tracks: string[] = [];
	for (const node of row.nodes) {
		const label = node instanceof Text && labelSize(node);
		if (!label) return;
		tracks.push(
			`calc.min(${width}, ${node.maxWidth}pt, ${label.points('width')})`,
		);
	}
	return tracks;
}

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
	if (item instanceof Row) {
		const tracks = labelTracks(item, 'inner');
		if (tracks)
			return `{ let inner = ${limit} - ${inset}pt; calc.min(inner, ${tracks.join(' + ')} + ${(tracks.length - 1) * item.settings.columnGap}pt) + ${inset}pt }`;
	}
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
	const tracks =
		!row.dynamicWidth &&
		row.settings.flexWrap !== 'wrap' &&
		row.nodes.length &&
		row.nodes.every((node) => !node.dynamicWidth)
			? row.nodes.map((node) => `${node.width}pt`)
			: row.settings.width === 'fit-content' &&
				labelTracks(row, 'region.width');
	const lines = tracks
		? `((start: 0, widths: (${tracks.join(', ')},)),)`
		: sourceLines(row, 'region.width');
	return `#layout(region => pdf-lib-row(${lines}, (${cells.map((cell) => `(track, split-row, row-height) => ${cell}`).join(', ')},), ${columnGap}pt, ${rowGap}pt, ${quoted(justifyContent ?? 'space-between')}, ${minimum}pt, ${fixed}, ${fit}))`;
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
// Probe inside the box so the width already excludes its borders and padding.
export function checkHeight(node: Node, content: string) {
	const height = node.fixedHeight - node.totalInsetY;
	// In reading coordinates a spine wraps against the physical height.
	if (node instanceof Text && node.settings.writingMode === 'sideways-lr') {
		const text = node.textLayout(node.lines, 'measure');
		return `#layout(region => { let label = [${text}]; assert(measure(label, width: ${height}pt).height <= region.width + 0.01pt, message: "horizontal-overflow: rotated text"); assert(measure(label, width: ${height + 0.05}pt).width <= ${height + 0.01}pt, message: "vertical-overflow: rotated text"); [${content}] })`;
	}
	return `#layout(region => { let body = [${content}]; assert(measure(body, width: region.width).height <= ${height + 0.01}pt, message: "vertical-overflow: fixed height"); body })`;
}

export class GridLayout extends GridBase {
	protected probeWidth(i: number, j: number) {
		const { content } = this.tracks.cellRows[i][j];
		const { labels } = this.renderer;
		const width = this.cellWidths[i][j];
		if (
			!this.dynamicWidth &&
			width > 0 &&
			labels &&
			!this.renderer.language &&
			isPlainCell(content) &&
			this.renderer.paragraphFont().bundledBase
		) {
			const texts = labels.cellWidths.get(width) ?? new Set<string>();
			texts.add(content);
			labels.cellWidths.set(width, texts);
			return;
		}
		return (body: string) =>
			`#layout(cell => { let value = [${body}]; assert(measure(value, width: cell.width + 0.05pt).width <= cell.width + 0.01pt, message: "horizontal-overflow: ${this.element} row ${i + 1}, cell ${j + 1}"); value })`;
	}
	protected trackList(tracks: Track[]) {
		const first = tracks[0];
		if (
			typeof first !== 'string' &&
			tracks.every(
				(track): track is Exclude<Track, string> =>
					typeof track !== 'string' && track.name === first.name,
			)
		)
			return `(${tracks.map((track) => track.tuple).join(',')},).map(${first.name})`;
		return `(${tracks.map((track) => (typeof track === 'string' ? track : `${track.name}(${track.tuple})`)).join(', ')},)`;
	}
	protected autoTrack(index: number) {
		if (this.dynamicWidth || this.contents) return;
		const row = this.tracks.cellRows[index];
		const { labels, language } = this.renderer;
		if (
			labels &&
			!language &&
			row.every(
				(cell, j): cell is typeof cell & { content: string } =>
					cell.child === undefined &&
					isPlainCell(cell.content) &&
					this.cellWidths[index][j] > 0,
			) &&
			this.renderer.paragraphFont().bundledBase
		) {
			// Rows with the same widths and insets differ only in their label indices.
			const indices: number[] = [];
			const heights = row.map(({ content, inset }, j) => {
				const { ref, index: id } = labels.measure(
					content,
					{},
					this.cellWidths[index][j],
				).width;
				indices.push(id);
				return `${inset.top + inset.bottom} + pdf-lib-computed.${ref}.at(r.at(${j})).height`;
			});
			const body = `calc.max(${heights.join(',')}) * 1pt`;
			const functions = labels.rowFunctions;
			let name = functions.get(body);
			if (!name) {
				name = `pdf-lib-height-${functions.size}`;
				functions.set(body, name);
			}
			return { name, tuple: `(${indices.join(',')},)` };
		}
		const cells: string[] = [];
		for (const { child, inset } of row) {
			const stack = child === undefined ? undefined : this.stacks[child];
			if (!stack?.sizes) return;
			cells.push(
				`(${stack.height + inset.top + inset.bottom}pt, ${stack.sizes.join(',')})`,
			);
		}
		return `pdf-lib-track((${cells.join(',')},))`;
	}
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
