import type { TypstDocument } from './document.ts';
import type { Text } from './nodes.ts';

export function directLimit(
	node: Text,
	renderer: TypstDocument,
	native = false,
) {
	const s = node.settings;
	if ((s.fontSize ?? renderer.fontSize) === 0) return;
	const sideways = s.writingMode === 'sideways-lr';
	const cross = s.alignContent ?? (sideways ? 'center' : 'start');
	const nowrap = s.whiteSpace === 'nowrap';
	const limited =
		!s.pageParts &&
		!s.linkFactory &&
		(nowrap ||
			s.lineClamp ||
			s.textOverflow ||
			(s.letterSpacing &&
				(native ||
					sideways ||
					node.dynamicWidth ||
					!node.wordsFit(node.lines, node.innerWidth))));
	if (!limited && !sideways && cross === 'start') return;
	const height =
		native || node.fixedHeight < 0
			? undefined
			: node.fixedHeight - node.totalInsetY;
	const cap = native
		? undefined
		: sideways
			? (height ?? renderer.contentHeight)
			: s.width === 'fit-content'
				? Math.min(
						node.maxWidth,
						node.parent?.innerWidth ??
							node.measurementWidth ??
							renderer.contentWidth,
					) -
					node.insets.left -
					node.insets.right
				: node.innerWidth;
	return {
		cross,
		sideways: sideways ? s.textAlign : undefined,
		lines: limited
			? {
					cap,
					advance: node.lineAdvance,
					available: !native && node.limitsHeight ? height : undefined,
					clamp: s.lineClamp,
					nowrap,
					overflow: s.textOverflow,
				}
			: undefined,
	};
}
