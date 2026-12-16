import { type Column, type Node, Row, Text } from './nodes.ts';

// An auto allocation must remain breakable: natural content can span pages.
export function distributeHeight(
	nodes: Node[],
	parts: string[],
	gaps: number[],
	minimum: number,
	bounded: boolean,
	grow: number,
	column: Column,
	allocation?: string,
) {
	const justify = column.settings.justifyContent;
	let fixed =
		column.renderer.remote &&
		bounded &&
		!allocation &&
		!column.settings.fillLastPage &&
		column.fixedHeight >= 0;
	const auto = nodes.filter((n) => n.settings.marginTop === 'auto').length;
	const shares = grow || auto || Math.max(1, nodes.length - 1);
	const definitions = nodes.map((node, i) => {
		const natural = node.flexHeight ?? node.fixedHeight;
		const base = Math.max(node.minHeight, natural);
		let height = natural >= 0 ? `${base}pt` : undefined;
		if (!height && node instanceof Text)
			height = node.renderer.remote?.labelSize(node, true)?.points('height');
		if (!height && node instanceof Row) height = node.flexLabelHeight;
		if (!height) {
			fixed = false;
			height = `calc.max(${base}pt, measure(item${i}(auto), width: size.width).height)`;
		}
		return `let item${i}(allocated) = [${parts[i]}]\nlet h${i} = ${height}`;
	});
	const placements = nodes.map((node, i) => {
		const space =
			!grow &&
			(auto
				? node.settings.marginTop === 'auto'
				: i && justify === 'space-between');
		const gap = gaps[i] ? `v(${gaps[i]}pt, weak: true)\n` : '';
		const weight = node.settings.flexGrow;
		const height = weight
			? `if extra > 0pt { h${i} + extra * ${weight} } else { ${node.fixedHeight >= 0 ? `h${i}` : 'auto'} }`
			: 'auto';
		return `${gap}${space ? 'v(extra)\n' : ''}item${i}(${height})`;
	});
	const available = fixed
		? `${column.fixedHeight - column.totalInsetY}pt`
		: bounded
			? `if ${allocation ? `${allocation} != auto and ` : ''}size.height / 1pt < calc.inf { size.height } else { ${minimum}pt }`
			: `${minimum}pt`;
	const body = `{
		${definitions.join('\n')}
		let available = ${available}
		let extra = calc.max(0pt, available - ${gaps.reduce((a, b) => a + b, 0)}pt - ${parts.map((_, i) => `h${i}`).join(' - ')}) / ${shares}
		${placements.join('\n')}
	}`;
	return fixed ? `#${body}` : `#layout(size => ${body})`;
}
