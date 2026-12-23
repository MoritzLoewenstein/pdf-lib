import type { ParsedImageBlock, ParsedLineBlock } from './delta.ts';
import { isPercentage, nodeLengthKeys } from './length.ts';
import { nodeSettings } from './node-settings.ts';

export interface DiagnosticNote {
	message: string;
	/** Generated Typst source, with one-based positions when available. */
	source?: {
		file: string;
		line?: number;
		column?: number;
		endLine?: number;
		endColumn?: number;
	};
}

export interface Diagnostic extends DiagnosticNote {
	code:
		| 'ambiguous-font-family'
		| 'fallback-font-overridden'
		| 'missing-glyph'
		| 'missing-font-family'
		| 'horizontal-overflow'
		| 'vertical-overflow'
		| 'invalid-geometry'
		| 'invalid-nesting'
		| 'invalid-reference'
		| 'invalid-page-break'
		| 'empty-body-node'
		| 'svg-warning'
		| 'typst-warning'
		| 'typst-error'
		| 'render-failed';
	hints?: DiagnosticNote[];
	trace?: DiagnosticNote[];
	/** Location in the authored layout tree, when available. */
	path?: string;
}

export interface RenderDiagnostics {
	errors: Diagnostic[];
	warnings: Diagnostic[];
}

export type RelayoutReason =
	| { type: 'link-label'; href: `#${string}` }
	| {
			type: 'header-height' | 'footer-height';
			pageNumber: number;
			previousHeight: number;
			requiredHeight: number;
	  }
	| { type: 'decoration-sample'; decoration: 'header' | 'footer' };

export interface RenderPass {
	durationMs: number;
	/** What triggered another document layout attempt. */
	reasons: RelayoutReason[];
}

export interface RenderMetrics {
	/** Elapsed time from the start of rendering through PDF export. */
	durationMs: number;
	/** All render time outside PDF serialization, including preparation and downloads. */
	layoutMs: number;
	/** Time spent serializing the PDF, or zero if export never started. */
	exportMs: number;
	/** Document layout attempts, including failed attempts and retries. */
	renderPasses: number;
	passes: RenderPass[];
	downloadCount: number;
	/** Elapsed time with at least one image or font download active. */
	downloadMs: number;
	/** Typst only: compile calls for queries and PDF export, excluding direct font measurements. */
	typstCompilerCalls?: number;
	/** Compilation and queries, excluding PDF export. */
	typstCompilerMs?: number;
	typstExportMs?: number;
}

export interface RenderResult<
	T extends ArrayBuffer | Uint8Array = ArrayBuffer,
> {
	pdf: T | null;
	/** Physical pages in the exported PDF, or null when rendering failed. */
	totalPages: number | null;
	diagnostics: RenderDiagnostics;
	metrics: RenderMetrics;
}

export function asUint8Array({
	pdf,
	...result
}: RenderResult): RenderResult<Uint8Array<ArrayBuffer>> {
	return { pdf: pdf && new Uint8Array(pdf), ...result };
}

export class LayoutFitError extends Error {
	readonly code:
		| 'invalid-geometry'
		| 'horizontal-overflow'
		| 'vertical-overflow'
		| 'invalid-reference'
		| 'invalid-nesting';
	constructor(
		message: string,
		code: LayoutFitError['code'] = 'vertical-overflow',
	) {
		super(message);
		this.code = code;
	}
}

export class FontSelectionError extends Error {
	readonly code: 'missing-font-family' | 'ambiguous-font-family';
	constructor(message: string, code: FontSelectionError['code']) {
		super(message);
		this.code = code;
	}
}

export function recordRenderFailure(
	diagnostics: RenderDiagnostics,
	error: unknown,
) {
	diagnostics.errors.push({
		code:
			error instanceof LayoutFitError || error instanceof FontSelectionError
				? error.code
				: 'render-failed',
		message: error instanceof Error ? error.message : String(error),
	});
}

export interface LayoutNode<N> {
	/** @internal */
	readonly blocks?: readonly (ParsedLineBlock | ParsedImageBlock)[];
	warnings?: Diagnostic[];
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

const geometryKeys = [
	'flex',
	'flexGrow',
	'lineHeight',
	...nodeLengthKeys.filter(
		(key) => key !== 'marginTop' && key !== 'marginBottom',
	),
];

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
	keys = Object.keys(values),
) {
	for (const key of keys) {
		const value = values[key];
		if (
			value === undefined ||
			(typeof value === 'number' &&
				Number.isFinite(value) &&
				(key === 'letterSpacing' ||
					(key === 'lineHeight' ? value >= 1 : value >= 0))) ||
			((key === 'width' || key === 'maxWidth' || key === 'flexBasis') &&
				isPercentage(value)) ||
			(key === 'width' && (value === 'fit-content' || value === 'auto')) ||
			(key === 'height' && value === 'auto') ||
			(key === 'fixedHeight' && value === -1)
		)
			continue;
		errors.push({
			code: 'invalid-geometry',
			path,
			message: `${key} must be a finite ${key === 'lineHeight' ? 'multiplier of at least 1' : key === 'letterSpacing' ? 'length' : 'nonnegative size'} (got ${String(value)}).`,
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
	inputRoot: string,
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
	layoutRoot = inputRoot,
) {
	const entries: LayoutEntry<N>[] = [];
	const ancestors: N[] = [];
	function checkSettings(settings: Record<string, unknown>, path: string) {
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
		checkGeometry(settings, path, diagnostics.errors, geometryKeys);
	}
	function checkLists(
		blocks: NonNullable<LayoutNode<N>['blocks']>,
		path: string,
	) {
		for (const block of blocks) {
			if (block.type !== 'line' || !block.sublists) continue;
			for (const { index, list } of block.sublists) {
				const childPath = `${path}.items[${index}]`;
				checkSettings(nodeSettings(list.settings), childPath);
				checkLists(list.blocks, childPath);
			}
		}
	}
	function visit(
		node: N,
		relative: string,
		canForceBreak: boolean,
		canFragment: boolean,
	) {
		const path = inputRoot + relative;
		node.warnings = diagnostics.warnings;
		if (ancestors.includes(node)) {
			diagnostics.errors.push({
				code: 'invalid-nesting',
				path,
				message: 'A layout node cannot contain itself.',
			});
			return;
		}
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
		checkSettings(settings, path);
		if (node.blocks) checkLists(node.blocks, path);
		checkGeometry(
			{ fixedHeight: node.fixedHeight, minHeight: node.minHeight },
			path,
			diagnostics.errors,
		);
		const breakable = canFragment && node.splittable && node.fixedHeight < 0;
		entries.push({
			node,
			path: layoutRoot + relative,
			parent: ancestors.at(-1),
			breakable,
		});
		const children = node.layoutChildren;
		if (!children.length) return;
		ancestors.push(node);
		const allowBreak = canForceBreak && node instanceof Column && breakable;
		for (let i = 0; i < children.length; i++) {
			visit(children[i], `${relative}.children[${i}]`, allowBreak, breakable);
		}
		ancestors.pop();
	}
	visit(root, '', flow, flow);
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
		const innerWidth = node.innerWidth;
		if (!Number.isFinite(innerWidth) || innerWidth < 0) {
			errors.push({
				code: 'invalid-geometry',
				path,
				message:
					'The box width must accommodate its horizontal padding and borders.',
			});
			continue;
		}
		const available = parent?.innerWidth ?? bodyWidth;
		const actual = width(node);
		if (actual - available > 1e-8) {
			errors.push({
				code: 'horizontal-overflow',
				path,
				message: `${node.constructor.name} is ${actual.toFixed(2)} units wide; available width is ${available.toFixed(2)}.`,
			});
			continue;
		}
		if (!(node instanceof Row)) continue;
		let tracks = 0;
		for (const line of node.wraps.length ? node.wraps : [node]) {
			const children = line.layoutChildren;
			const gap = node.settings.columnGap ?? 0;
			const total = children.reduce((sum, child) => sum + width(child), 0);
			tracks = Math.max(tracks, total + Math.max(0, children.length - 1) * gap);
		}
		if (tracks - innerWidth > 1e-8) {
			errors.push({
				code: 'horizontal-overflow',
				path,
				message: `Row tracks need ${tracks.toFixed(2)} units; inner width is ${innerWidth.toFixed(2)}.${node.settings.flexWrap === 'wrap' ? '' : ' Set flexWrap to "wrap" or reduce the track widths.'}`,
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
