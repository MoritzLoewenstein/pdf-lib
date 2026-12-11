export interface Diagnostic {
	code:
		| 'ambiguous-font-family'
		| 'fallback-font-overridden'
		| 'missing-font-family'
		| 'horizontal-overflow'
		| 'vertical-overflow'
		| 'invalid-geometry'
		| 'invalid-nesting'
		| 'invalid-page-break'
		| 'empty-body-node'
		| 'render-failed';
	message: string;
	/** Location in the authored layout tree, when available. */
	path?: string;
}

export interface RenderDiagnostics {
	errors: Diagnostic[];
	warnings: Diagnostic[];
}

export interface RenderResult<
	T extends ArrayBuffer | Uint8Array = ArrayBuffer,
> {
	pdf: T | null;
	diagnostics: RenderDiagnostics;
}

export function asUint8Array({
	pdf,
	diagnostics,
}: RenderResult): RenderResult<Uint8Array<ArrayBuffer>> {
	return { pdf: pdf && new Uint8Array(pdf), diagnostics };
}

export class LayoutFitError extends Error {
	readonly code: 'horizontal-overflow' | 'vertical-overflow';
	constructor(
		message: string,
		code: LayoutFitError['code'] = 'vertical-overflow',
	) {
		super(message);
		this.code = code;
	}
}

export function recordRenderFailure(
	diagnostics: RenderDiagnostics,
	error: unknown,
) {
	diagnostics.errors.push({
		code: error instanceof LayoutFitError ? error.code : 'render-failed',
		message: error instanceof Error ? error.message : String(error),
	});
}

interface LayoutNode<N> {
	readonly renderer: object;
	readonly layoutChildren: readonly N[];
	readonly settings: {
		flexWrap?: 'wrap' | 'nowrap';
		columnGap?: number;
		width?: number | string;
	};
	readonly width: number;
	readonly innerWidth: number;
	readonly splittable: boolean;
	readonly fixedHeight: number;
	readonly minHeight: number;
	readonly totalInsetY: number;
}

interface LayoutEntry<N> {
	node: N;
	path: string;
	parent?: N;
	breakable: boolean;
}

export function checkGeometry(
	values: Record<string, unknown>,
	path: string,
	errors: Diagnostic[],
) {
	for (const [key, value] of Object.entries(values)) {
		if (
			value === undefined ||
			(key === 'width' && (value === 'fit-content' || value === 'auto')) ||
			(key === 'height' && value === 'auto') ||
			(key === 'fixedHeight' && value === -1) ||
			(typeof value === 'number' && Number.isFinite(value) && value >= 0)
		)
			continue;
		errors.push({
			code: 'invalid-geometry',
			path,
			message: `${key} must be a finite nonnegative size (got ${String(value)}).`,
		});
	}
}

export function checkPageBody(
	width: number,
	height: number,
	path: string,
	errors: Diagnostic[],
) {
	if (
		!Number.isFinite(width) ||
		!Number.isFinite(height) ||
		width <= 0 ||
		height <= 0
	)
		errors.push({
			code: 'invalid-geometry',
			path,
			message:
				'Page insets and decorations must leave a positive body width and height.',
		});
}

export function inspectLayout<N extends LayoutNode<N>>(
	root: N,
	path: string,
	flow: boolean,
	{
		Column,
		Page,
		PageBreak,
	}: Record<
		'Column' | 'Page' | 'PageBreak',
		abstract new (
			...args: never[]
		) => N
	>,
	diagnostics: RenderDiagnostics,
	renderer: { hasFontFamily(name: string): boolean },
	singlePage = false,
	owners?: Map<N, string>,
) {
	const entries: LayoutEntry<N>[] = [];
	const ancestors: N[] = [];
	function visit(
		node: N,
		path: string,
		canForceBreak: boolean,
		canFragment: boolean,
	) {
		if (ancestors.includes(node)) {
			diagnostics.errors.push({
				code: 'invalid-nesting',
				path,
				message: 'A layout node cannot contain itself.',
			});
			return;
		}
		if (node?.renderer !== renderer) {
			diagnostics.errors.push({
				code: 'invalid-nesting',
				path,
				message: 'This node belongs to a different renderer.',
			});
			return;
		}
		const owner = owners?.get(node);
		if (owner !== undefined && owner !== path) {
			diagnostics.errors.push({
				code: 'invalid-nesting',
				path,
				message: `This node is already placed at ${owner}. Create a separate node for each placement.`,
			});
			return;
		}
		owners?.set(node, path);
		if (node instanceof Page && (node !== root || !singlePage)) {
			diagnostics.errors.push({
				code: 'invalid-nesting',
				path,
				message: 'Page must be a top-level document node.',
			});
			return;
		}
		if (node instanceof PageBreak) {
			if (!canForceBreak)
				diagnostics.errors.push({
					code: 'invalid-page-break',
					path,
					message:
						'PageBreak requires document flow and only variable-height Column ancestors with breakInside: auto.',
				});
			return;
		}
		const settings = node.settings as Record<string, unknown>;
		for (const key of ['fontFamily', 'fallbackFont']) {
			const family = settings[key];
			if (typeof family === 'string' && !renderer.hasFontFamily(family)) {
				diagnostics.errors.push({
					code: 'missing-font-family',
					path,
					message: `Unknown ${key} "${family}". Register it with addFont() or choose an available family.`,
				});
			}
		}
		checkGeometry(
			Object.fromEntries(
				[
					'width',
					'maxWidth',
					'height',
					'maxHeight',
					'paddingLeft',
					'paddingRight',
					'paddingTop',
					'paddingBottom',
					'borderRadius',
					'borderTopLeftRadius',
					'borderTopRightRadius',
					'borderBottomRightRadius',
					'borderBottomLeftRadius',
					'gap',
					'rowGap',
					'columnGap',
					'textDecorationThickness',
					'fontSize',
					'lineHeight',
				].map((key) => [key, settings[key]]),
			),
			path,
			diagnostics.errors,
		);
		checkGeometry(
			{ fixedHeight: node.fixedHeight, minHeight: node.minHeight },
			path,
			diagnostics.errors,
		);
		const breakable = canFragment && node.splittable && node.fixedHeight < 0;
		entries.push({ node, path, parent: ancestors.at(-1), breakable });
		ancestors.push(node);
		for (const [i, child] of node.layoutChildren.entries()) {
			visit(
				child,
				`${path}.children[${i}]`,
				canForceBreak && node instanceof Column && breakable,
				breakable,
			);
		}
		ancestors.pop();
	}
	visit(root, path, flow, flow);
	return entries;
}

export function checkWidths<N extends LayoutNode<N>>(
	entries: readonly { node: N; path: string; parent?: N }[],
	bodyWidth: number,
	Row: abstract new (...args: never[]) => N & { wraps: readonly N[] },
	errors: Diagnostic[],
	width = (node: N) => node.width,
) {
	for (const { node, parent, path } of entries) {
		if (!Number.isFinite(node.innerWidth) || node.innerWidth < 0) {
			errors.push({
				code: 'invalid-geometry',
				path,
				message:
					'The box width must accommodate its horizontal padding and borders.',
			});
			continue;
		}
		const available = parent?.innerWidth ?? bodyWidth;
		const lines =
			node instanceof Row ? (node.wraps.length ? node.wraps : [node]) : [];
		const tracks = Math.max(
			0,
			...lines.map(
				({ layoutChildren: children }) =>
					children.reduce((sum, child) => sum + width(child), 0) +
					Math.max(0, children.length - 1) * (node.settings.columnGap ?? 0),
			),
		);
		if (width(node) - available > 1e-8) {
			errors.push({
				code: 'horizontal-overflow',
				path,
				message: `${node.constructor.name} is ${width(node).toFixed(2)} units wide; available width is ${available.toFixed(2)}.`,
			});
		} else if (lines.length && tracks - node.innerWidth > 1e-8) {
			errors.push({
				code: 'horizontal-overflow',
				path,
				message: `Row tracks need ${tracks.toFixed(2)} units; inner width is ${node.innerWidth.toFixed(2)}.${node.settings.flexWrap === 'wrap' ? '' : ' Set flexWrap to "wrap" or reduce the track widths.'}`,
			});
		}
	}
}

export function heightLimits<N extends LayoutNode<N>>(
	entries: readonly LayoutEntry<N>[],
	available: number,
) {
	const inner = new Map<N, number>();
	return entries.map((entry) => {
		const { node, parent } = entry;
		const limit = (parent && inner.get(parent)) ?? available;
		const insetHeight = node.totalInsetY;
		inner.set(
			node,
			Math.min(limit, node.fixedHeight < 0 ? limit : node.fixedHeight) -
				insetHeight,
		);
		return { ...entry, limit, insetHeight };
	});
}

export function checkHeight(
	{
		node,
		path,
		breakable,
		limit,
		insetHeight,
	}: {
		node: { fixedHeight: number; minHeight: number };
		path: string;
		breakable: boolean;
		limit: number;
		insetHeight: number;
	},
	height: number,
	errors: Diagnostic[],
) {
	const fixed = node.fixedHeight;
	height = Math.max(height, insetHeight);
	const required = Math.max(
		breakable ? Math.max(node.minHeight, insetHeight) : height,
		fixed,
	);
	if (fixed >= 0 && height > fixed + 0.01) {
		errors.push({
			code: 'vertical-overflow',
			path,
			message: `Content needs ${height.toFixed(2)} pt; fixed height is ${fixed.toFixed(2)} pt.`,
		});
	} else if (required > limit + 0.01) {
		errors.push({
			code: 'vertical-overflow',
			path,
			message: `${node.constructor.name} needs ${required.toFixed(2)} pt; available height is ${limit.toFixed(2)} pt.`,
		});
	}
}
