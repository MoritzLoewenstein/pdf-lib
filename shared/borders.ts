import { parseDeltaColor } from './delta.ts';
import { points } from './length.ts';
import type { BorderSettings, ColorInput, NodeSettings } from './types.ts';

function stroke(width: number, color: ColorInput) {
	if (!Number.isFinite(width) || width < 0)
		throw new Error('Border width must be a finite, nonnegative number.');
	const channels = parseDeltaColor(color);
	if (!channels)
		throw new Error('Invalid border color. Use hex or an RGB(A) tuple.');
	if (width === 0) return;
	const [red, green, blue, alpha] = channels;
	return {
		width,
		color: [red, green, blue] as const,
		opacity:
			alpha === undefined
				? 1
				: Array.isArray(color) && alpha <= 1
					? alpha
					: alpha / 255,
	};
}

function shorthand(value: string | undefined) {
	if (value === undefined || value === 'unset') return;
	const match =
		typeof value === 'string' &&
		/^(\S+)\s+solid\s+(#[\da-f]{3}|#[\da-f]{6}|#[\da-f]{8})$/i.exec(
			value.trim(),
		);
	const width = match ? points(match[1]) : NaN;
	if (!match || !Number.isFinite(width) || width < 0)
		throw new Error(
			'Invalid border shorthand. Use an absolute length, solid, and a hex color, or "unset".',
		);
	return { width, color: match[2] };
}

export function resolveBorders(settings: BorderSettings) {
	const base = shorthand(settings.border);
	const style = settings.borderStyle ?? (base && 'solid');
	if (style !== undefined && style !== 'solid')
		throw new Error('Invalid borderStyle. Only "solid" is supported.');
	const global =
		style &&
		stroke(
			points(settings.borderWidth ?? base?.width ?? 1),
			settings.borderColor ?? base?.color ?? '#000',
		);
	const edge = (value: BorderSettings['border']) => {
		if (value === undefined) return global;
		const border = shorthand(value);
		return border && stroke(border.width, border.color);
	};
	return {
		top: edge(settings.borderTop),
		right: edge(settings.borderRight),
		bottom: edge(settings.borderBottom),
		left: edge(settings.borderLeft),
	};
}

export function boxInsets(
	settings: Pick<
		NodeSettings,
		'paddingTop' | 'paddingRight' | 'paddingBottom' | 'paddingLeft'
	> &
		BorderSettings,
	borders = resolveBorders(settings),
) {
	return {
		top: points(settings.paddingTop ?? 0) + (borders.top?.width ?? 0),
		right: points(settings.paddingRight ?? 0) + (borders.right?.width ?? 0),
		bottom: points(settings.paddingBottom ?? 0) + (borders.bottom?.width ?? 0),
		left: points(settings.paddingLeft ?? 0) + (borders.left?.width ?? 0),
	};
}
