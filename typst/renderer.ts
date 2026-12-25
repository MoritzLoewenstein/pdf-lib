import {
	referenceOverflow,
	referenceVerticalOverflow,
} from '../shared/contents.ts';
import {
	type DecorationHeights,
	type MeasureOptions,
	measureNode,
} from '../shared/document.ts';
import { FontFamilies } from '../shared/font-face.ts';
import { bundledFontFamily } from '../shared/font-preset.ts';
import type {
	FooterOptions,
	HeaderOptions,
	PageOptions,
} from '../shared/index.ts';
import {
	asUint8Array,
	type Diagnostic,
	type RenderDiagnostics,
	type RenderMetrics,
	type RenderResult,
	recordRenderFailure,
} from '../shared/layout-diagnostics.ts';
import type { Node as AuthoredNode } from '../shared/nodes.ts';
import { pageOverflow } from '../shared/reference.ts';
import type { FontFaceOptions } from '../shared/types.ts';
import { timed, withDirectCompiler } from './compiler.ts';
import { type RendererOptions, TypstDocument } from './document.ts';
import { exportNode } from './export-nodes.ts';

type NativeNode = AuthoredNode & { create?: never };

export type { RendererOptions };
export class Renderer extends TypstDocument {
	declare add: (...nodes: NativeNode[]) => this;
	declare addPage: (node: NativeNode, options?: PageOptions) => this;
	declare setHeader: (node: NativeNode, options?: HeaderOptions) => this;
	declare setFooter: (node: NativeNode, options?: FooterOptions) => this;
	declare setEndOfDocument: (node: NativeNode) => this;
	private readonly families = new FontFamilies();
	private readonly fonts: Uint8Array[] = [];
	#availableFamilies = new Set<string>();

	constructor(options: RendererOptions = {}) {
		super(options);
		if (this.useBundledFonts)
			this.#availableFamilies.add(bundledFontFamily.toLowerCase());
	}
	/** @internal */
	hasFontFamily(name: string) {
		return this.#availableFamilies.has(
			this.families.embeddedName({}, name).toLowerCase(),
		);
	}
	/** @internal */
	fontFamily(
		name?: string,
		face?: FontFaceOptions,
		warnings?: RenderDiagnostics['warnings'],
	) {
		// The paragraph base is also resolved for runs that never use the regular face.
		if (!this.useBundledFonts) {
			if (!face)
				return name
					? this.families.embeddedName({}, name)
					: (this.families.baseFamily() ?? '');
			return this.families.embeddedName(
				face,
				this.families.requireFamily(name, face, true),
			);
		}
		this.requireStyle(face?.fontStyle ?? 'normal');
		const family = name ?? this.families.defaultName(face ?? {}, warnings);
		return this.families.embeddedName(face ?? {}, family);
	}

	/** Register a static or variable font using its metadata and an optional family alias. */
	async addFont(
		source: string | Uint8Array,
		options: { fontFamily?: string } = {},
	): Promise<void> {
		const face = await this.families.load(source, options, this.downloads);
		this.families.add(face);
		if (this.fonts.includes(face.bytes)) return;
		this.bundledFamilyOverridden ||=
			face.typstFamily.toLowerCase() === bundledFontFamily.toLowerCase();
		this.#availableFamilies.add(face.typstFamily.toLowerCase());
		this.fonts.push(face.bytes);
	}

	#metrics?: Required<RenderMetrics>;
	#pending?: Promise<RenderResult>;
	/** Measure at the available parent width. Render to check final page fit. */
	async measure(node: NativeNode, options: MeasureOptions = {}) {
		return measureNode(
			node,
			options,
			this.measurementContext(node),
			async (layout) => {
				const json = JSON.stringify(await exportNode(this, layout));
				const files = await this.#files();
				const [width, height] = await withDirectCompiler(
					this.options.fontPreset,
					this.styles,
					this.options.wasmUrl,
					this.fonts,
					(compiler) =>
						compiler.measure_node(
							json,
							layout.measurementWidth ?? this.contentWidth,
							this.lang,
							files,
						),
				);
				return { width, height };
			},
		);
	}
	async #files(): Promise<[string, Uint8Array][]> {
		const assets = await Promise.all(this.assets.values());
		return assets.map(({ name, bytes }) => [name, bytes]);
	}

	async #render(
		headerHeights: DecorationHeights,
		footerHeights: DecorationHeights,
	) {
		const prepared = await this.prepare(headerHeights, footerHeights);
		if (!prepared) return null;
		const files = await this.#files();
		const [pdf, totalPages, warnings] = await withDirectCompiler(
			this.options.fontPreset,
			this.styles,
			this.options.wasmUrl,
			this.fonts,
			(compiler, overrides) => {
				if (this.useBundledFonts)
					this.families.warnFallbackOverride(
						this.diagnostics.warnings,
						overrides,
					);
				return timed(this.#metrics, () => compiler.render(prepared, files));
			},
		);
		this.diagnostics.warnings.push(...warnings);
		return { pdf: pdf.slice().buffer, totalPages };
	}
	toArrayBuffer(): Promise<RenderResult> {
		this.#pending ??= this.#renderResult().finally(() => {
			this.activePageSize = this.pageSize;
			this.#pending = undefined;
		});
		return this.#pending;
	}

	toUint8Array() {
		return this.toArrayBuffer().then(asUint8Array);
	}

	async #renderResult(): Promise<RenderResult> {
		const start = performance.now();
		this.downloads.reset();
		const metrics: Required<RenderMetrics> = {
			durationMs: 0,
			layoutMs: 0,
			exportMs: 0,
			renderPasses: 0,
			passes: [],
			downloadCount: 0,
			downloadMs: 0,
			typstCompilerCalls: 0,
			typstCompilerMs: 0,
			typstExportMs: 0,
		};
		this.#metrics = metrics;
		const diagnostics: RenderDiagnostics = { errors: [], warnings: [] };
		this.diagnostics = diagnostics;
		let result = null;
		try {
			result = await this.renderWithDecorations(
				diagnostics,
				metrics,
				(headerHeights, footerHeights) =>
					this.#render(headerHeights, footerHeights),
			);
		} catch (error) {
			if (
				error instanceof Error &&
				'typstDiagnostics' in error &&
				Array.isArray(error.typstDiagnostics)
			) {
				for (const diagnostic of error.typstDiagnostics as Diagnostic[]) {
					if (
						diagnostic.code === 'typst-warning' ||
						diagnostic.code === 'empty-body-node'
					) {
						diagnostics.warnings.push(diagnostic);
						continue;
					}
					const missing =
						diagnostic.message.match(
							/label `<pdf-lib-target:(.*?)>` does not exist/,
						) ??
						diagnostic.message.match(/missing link target pdf-lib-target:(.+)/);
					const overflow = [
						'Text does not fit within the available width.',
						pageOverflow,
						referenceOverflow,
						referenceVerticalOverflow,
					].find(
						(reason) =>
							diagnostic.message === reason ||
							diagnostic.message.includes(`panicked with: ${reason}`),
					);
					const nativeOverflow = diagnostic.message.match(
						/^(vertical-overflow|horizontal-overflow): (?:([^ ]+\[\d+\]|header|footer|endOfDocument) )?/,
					);
					if (missing) {
						diagnostic.code = 'invalid-reference';
						diagnostic.message = `Unknown reference: #${missing[1]}`;
					} else if (diagnostic.message === 'missing link target') {
						diagnostic.code = 'invalid-reference';
					} else if (nativeOverflow) {
						diagnostic.code =
							nativeOverflow[1] === 'vertical-overflow'
								? 'vertical-overflow'
								: 'horizontal-overflow';
						if (nativeOverflow[2]) diagnostic.path = nativeOverflow[2];
						diagnostic.message = diagnostic.message.slice(
							nativeOverflow[0].length,
						);
					} else if (overflow) {
						diagnostic.code =
							overflow === referenceVerticalOverflow
								? 'vertical-overflow'
								: 'horizontal-overflow';
						diagnostic.message = overflow;
					}
					diagnostics.errors.push(diagnostic);
				}
			} else recordRenderFailure(diagnostics, error);
		}
		this.#metrics = undefined;
		metrics.downloadCount = this.downloads.count;
		metrics.downloadMs = this.downloads.durationMs;
		metrics.durationMs = performance.now() - start;
		metrics.exportMs = metrics.typstExportMs;
		metrics.layoutMs = metrics.durationMs - metrics.exportMs;
		return {
			pdf: result?.pdf ?? null,
			totalPages: result?.totalPages ?? null,
			diagnostics,
			metrics,
		};
	}
}
