import { points } from './length.ts';
import type { BorderSettings, PaddingSettings } from './types.ts';
import { convertColor } from './util.ts';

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
function borderJoinAngles(
	widths: readonly number[],
	matching: number,
): number[] {
	return widths.map((next, i) => {
		const previous = widths[(i + 3) % 4];
		const start = Math.PI + (i * Math.PI) / 2;
		if (previous === next || matching & (1 << i)) return start + Math.PI / 4;
		if (!previous) return start;
		if (!next) return start + Math.PI / 2;
		const length = Math.hypot(previous, next);
		const x = previous / length;
		const y = next / length;
		const distance = 1 / (x + y + Math.sqrt(2 * x * y));
		return start + Math.atan2(1 - distance * y, 1 - distance * x);
	});
}

/** Two clockwise arc segments form each side, on opposite ends of its straight edge. */
function roundedSideArcs(side: number, joins: readonly number[]) {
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

function unitArcs(widths: number[], matching: number, key: string) {
	const joins = borderJoinAngles(widths, matching);
	const outer = widths.map((_, i) => roundedSideArcs(i, joins));
	// Trace the inner edge backwards to close the band between the curves.
	const inner = outer.map((side, i) => {
		if (!widths[i]) return [];
		return side
			.map(({ corner, points }) => ({ corner, points: [...points].reverse() }))
			.reverse();
	});
	return { outer, inner, widths, key };
}

const borderless = unitArcs([0, 0, 0, 0], 0, 'none');
const arcCache = new Map<string, typeof borderless>();

/** Only the boundary between different paints needs a width-dependent join. */
export function borderArcs(edges: ReturnType<typeof resolveBorders>['top'][]) {
	if (!edges.some(Boolean)) return borderless;
	let matching = 0;
	const widths = edges.map((edge, i) => {
		const previous = edges[(i + 3) % 4];
		if (
			edge &&
			previous &&
			edge.width !== previous.width &&
			edge.opacity === previous.opacity &&
			edge.color.every((c, j) => c === previous.color[j])
		)
			matching |= 1 << i;
		return edge?.width ?? 0;
	});
	const key = `${widths.join(',')}:${matching}`;
	let arcs = arcCache.get(key);
	if (!arcs) {
		arcs = unitArcs(widths, matching, key);
		// Bound retained geometry for long-lived renderers with arbitrary widths.
		if (arcCache.size >= 64) arcCache.clear();
		arcCache.set(key, arcs);
	}
	return arcs;
}

/** Scale all outer corners together, then fit the inset ellipses on each axis. */
export function roundedBorder(
	width: number,
	height: number,
	requested: readonly number[],
	{ outer, inner, widths }: ReturnType<typeof borderArcs>,
	x = 0,
	y = 0,
) {
	const [tl, tr, br, bl] = requested;
	const scale = Math.min(
		1,
		Math.max(0, width) / (Math.max(tl + tr, bl + br) || 1),
		Math.max(0, height) / (Math.max(tl + bl, tr + br) || 1),
	);
	const radii = requested.map((radius) => radius * scale);
	function sides(arcs: typeof outer, [t, r, b, l]: readonly number[]) {
		const w = Math.max(0, width - l - r);
		const h = Math.max(0, height - t - b);
		const rx = radii.map((radius, i) =>
			Math.max(0, radius - (i === 1 || i === 2 ? r : l)),
		);
		const ry = radii.map((radius, i) => Math.max(0, radius - (i >= 2 ? b : t)));
		const maxX = Math.max(rx[0] + rx[1], rx[2] + rx[3]);
		const maxY = Math.max(ry[0] + ry[3], ry[1] + ry[2]);
		const sx = maxX > w ? w / maxX : 1;
		const sy = maxY > h ? h / maxY : 1;
		return arcs.map((side) =>
			side.map(({ corner, points }) => {
				const a = rx[corner] * sx;
				const b = ry[corner] * sy;
				const cx = x + l + (corner === 1 || corner === 2 ? w - a : a);
				const cy = y + t + (corner >= 2 ? h - b : b);
				return {
					corner,
					curved: !!(a || b),
					points: points.map(([px, py]) => [cx + a * px, cy + b * py]),
				};
			}),
		);
	}
	return {
		outer: sides(outer, [0, 0, 0, 0]),
		inner: widths.some(Boolean) ? sides(inner, widths) : [],
	};
}

function stroke(width: number, color: unknown) {
	if (!Number.isFinite(width) || width < 0)
		throw new Error('Border width must be a finite, nonnegative number.');
	const channels = convertColor(color);
	if (width === 0) return;
	const [red, green, blue, alpha] = channels;
	return {
		width,
		color: [red, green, blue] as const,
		opacity: alpha ?? 1,
	};
}

function shorthand(value: string | undefined) {
	if (value === undefined || value === 'none') return;
	const match =
		typeof value === 'string' &&
		/^(\S+)\s+solid\s+(#[\da-f]{3}|#[\da-f]{6}|#[\da-f]{8})$/i.exec(
			value.trim(),
		);
	const width = match ? points(match[1]) : NaN;
	if (!match || !Number.isFinite(width) || width < 0)
		throw new Error(
			'Invalid border shorthand. Use an absolute length, solid, and a hex color, or "none".',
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
	settings: PaddingSettings & BorderSettings,
	borders = resolveBorders(settings),
) {
	const { padding = 0 } = settings;
	return {
		top: points(settings.paddingTop ?? padding) + (borders.top?.width ?? 0),
		right:
			points(settings.paddingRight ?? padding) + (borders.right?.width ?? 0),
		bottom:
			points(settings.paddingBottom ?? padding) + (borders.bottom?.width ?? 0),
		left: points(settings.paddingLeft ?? padding) + (borders.left?.width ?? 0),
	};
}
