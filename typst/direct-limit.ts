import type { TypstDocument } from './document.ts';
import type { Text } from './nodes.ts';

export function directLimit(node: Text, renderer: TypstDocument) {
	const s = node.settings;
	const size = s.fontSize ?? renderer.fontSize;
	if (size === 0) return;
	const sideways = s.writingMode === 'sideways-lr';
	const cross = s.alignContent ?? (sideways ? 'center' : 'start');
	const nowrap = s.whiteSpace === 'nowrap';
	const limited =
		!s.pageParts &&
		!s.linkFactory &&
		(nowrap || s.lineClamp || s.textOverflow || s.letterSpacing);
	if (!limited && !sideways && cross === 'start') return;
	return {
		cross,
		sideways: sideways ? s.textAlign : undefined,
		lines: limited
			? {
					advance: size * (s.lineHeight ?? renderer.lineHeight),
					clamp: s.lineClamp,
					nowrap,
					overflow: s.textOverflow,
				}
			: undefined,
	};
}
