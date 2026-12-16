import type { ColumnSettings } from '../shared/types.ts';
import { type Node, Text } from './nodes.ts';

// An auto allocation must remain breakable: natural content can span pages.
export function distributeHeight(
	nodes: Node[],
	parts: string[],
	gaps: number[],
	minimum: number,
	bounded: boolean,
	grow: number,
	justify: ColumnSettings['justifyContent'],
	allocation?: string,
) {
	const auto = nodes.filter((n) => n.settings.marginTop === 'auto').length;
	const shares = grow || auto || Math.max(1, nodes.length - 1);
	const definitions = nodes.map((node, i) => {
		const natural = node.flexHeight ?? node.fixedHeight;
		const base = Math.max(node.minHeight, natural);
		const measured =
			natural < 0 &&
			node instanceof Text &&
			node.renderer.remote?.labelSize(node, true);
		const height =
			natural >= 0
				? `${base}pt`
				: measured
					? measured.points('height')
					: `calc.max(${base}pt, measure(item${i}(auto), width: size.width).height)`;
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
	const available = bounded
		? `if ${allocation ? `${allocation} != auto and ` : ''}size.height / 1pt < calc.inf { size.height } else { ${minimum}pt }`
		: `${minimum}pt`;
	return `#layout(size => {
		${definitions.join('\n')}
		let available = ${available}
		let extra = calc.max(0pt, available - ${gaps.reduce((a, b) => a + b, 0)}pt - ${parts.map((_, i) => `h${i}`).join(' - ')}) / ${shares}
		${placements.join('\n')}
	})`;
}
