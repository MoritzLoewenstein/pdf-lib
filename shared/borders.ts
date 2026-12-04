import { parseDeltaColor } from './delta.ts';
import { points } from './length.ts';
import type { BorderSettings, ColorInput, NodeSettings } from './types.ts';

/** Outer radii in points, clockwise from the top left. */
export function borderRadii(settings: BorderSettings): number[] {
	const fallback = settings.borderRadius ?? 0;
	return [
		settings.borderTopLeftRadius,
		settings.borderTopRightRadius,
		settings.borderBottomRightRadius,
		settings.borderBottomLeftRadius,
	].map((radius) => points(radius ?? fallback));
}

/** Split the corner where the line between the outer and inner box corners
 * meets the outer arc. Reuse that angle on the inner arc to join the two. */
export function borderJoinAngles(widths: readonly number[]): number[] {
	return widths.map((next, i) => {
		const previous = widths[(i + 3) % 4];
		const length = Math.hypot(previous, next);
		const start = Math.PI + (i * Math.PI) / 2;
		if (!length) return start + Math.PI / 4;
		const x = previous / length;
		const y = next / length;
		const distance = 1 / (x + y + Math.sqrt(2 * x * y));
		return start + Math.atan2(1 - distance * y, 1 - distance * x);
	});
}

/** Two clockwise arc segments form each side, on opposite ends of its straight edge. */
export function roundedSideArcs(side: number, joins: readonly number[]) {
	const next = (side + 1) % 4;
	const tangent = ((3 + side) * Math.PI) / 2;
	const arc = (corner: number, from: number, to: number) => {
		const k = (4 / 3) * Math.tan((to - from) / 4);
		const x0 = Math.cos(from);
		const y0 = Math.sin(from);
		const x1 = Math.cos(to);
		const y1 = Math.sin(to);
		return {
			corner,
			points: [
				[x0, y0],
				[x0 - k * y0, y0 + k * x0],
				[x1 + k * y1, y1 - k * x1],
				[x1, y1],
			],
		};
	};
	return [
		arc(side, joins[side], tangent),
		arc(next, tangent, joins[next] + (next === 0 ? 2 * Math.PI : 0)),
	];
}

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
