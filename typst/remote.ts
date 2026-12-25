import { cachedResource, isRemote } from '../shared/download.ts';
import { bundledFontFamily, defaultFontPreset } from '../shared/font-preset.ts';
import { loadFont } from '../shared/font-source.ts';
import type { Node as AuthoredNode } from '../shared/nodes.ts';
import type { FontFaceOptions } from '../shared/types.ts';
import {
	imageDimensions,
	type RendererOptions,
	TypstDocument,
} from './document.ts';

export class RemoteDocument extends TypstDocument {
	readonly #delegateResources: boolean;
	#paths = new Map<string, string>();
	#resources: Record<string, string> = {};
	#files: Record<string, Uint8Array> = {};
	#fonts: (string | Uint8Array)[] = [];
	#aliases = new Map<string, number>();
	#uploads = new Map<string, Promise<Uint8Array>>();

	constructor(options: RendererOptions & { delegateResources?: boolean }) {
		super(options);
		this.#delegateResources = options.delegateResources ?? false;
	}

	#delegate(source: string) {
		if (source.startsWith('key-file:')) return source;
		if (!this.#delegateResources || !isRemote(source)) return;
		const url = new URL(source, globalThis.location?.href);
		if (!url.username && !url.password && url.protocol === 'https:') {
			url.hash = '';
			return url.href;
		}
	}

	addFont(
		source: string | Uint8Array,
		{ fontFamily }: { fontFamily?: string } = {},
	) {
		const key =
			typeof source === 'string' ? (this.#delegate(source) ?? source) : source;
		let index = this.#fonts.indexOf(key);
		if (index < 0) index = this.#fonts.push(key) - 1;
		if (fontFamily) this.#aliases.set(fontFamily, index);
		// Until the worker inspects the fonts even a preset family may be overridden.
		this.bundledFamilyOverridden = true;
	}

	protected get hasCustomFonts() {
		return this.#fonts.length > 0;
	}
	protected get baseFamily() {
		// Empty means the first registered family, whose name only the worker knows.
		return this.hasCustomFonts
			? ''
			: this.styles !== 'none'
				? bundledFontFamily
				: undefined;
	}
	hasFontFamily(name: string) {
		return this.hasCustomFonts || this.isBundledFont(name);
	}
	fontFamily(name?: string, face?: FontFaceOptions) {
		this.requireStyle(face?.fontStyle ?? 'normal');
		if (!this.hasCustomFonts && !this.useBundledFonts)
			throw new Error('Register a font with addFont() before rendering text.');
		if (this.hasCustomFonts) {
			const index = name ? this.#aliases.get(name) : 0;
			if (index !== undefined) return `\0font:${index}`;
		}
		return name ?? this.baseFamily ?? bundledFontFamily;
	}

	async #fontFiles() {
		const uploads: Promise<Uint8Array>[] = [];
		const fonts = this.#fonts.map((source) => {
			if (typeof source !== 'string')
				return { upload: uploads.push(Promise.resolve(source)) - 1 };
			const url = this.#delegate(source);
			if (url) return { url };
			const bytes = cachedResource(this.#uploads, source, () =>
				loadFont(source, this.downloads),
			);
			return { upload: uploads.push(bytes) - 1 };
		});
		return { fonts, uploads: await Promise.all(uploads) };
	}

	override async imagePath(source: string) {
		const url = this.#delegate(source);
		if (url) {
			let path = this.#paths.get(url);
			if (!path) {
				path = `assets/image-${this.assetId++}`;
				this.#paths.set(url, path);
			}
			this.#resources[path] = url;
			// An uninspected SVG may contain styled text.
			if (!/\.(?:png|jpe?g|webp|gif)$/i.test(new URL(url).pathname))
				this.requireStyle('both');
			return path;
		}
		const { name, bytes } = await this.asset(source);
		this.#files[name] = bytes;
		return name;
	}

	#dimensions = new Map<string, Promise<ReturnType<typeof imageDimensions>>>();

	override async getSvgDimensions(source: string) {
		if (source.startsWith('key-file:'))
			throw new Error('Use fixed dimensions for saved SVG files.');
		return super.getSvgDimensions(source);
	}

	getImageDimensions(
		source: string,
		{ byteRange = !!this.#delegate(source) } = {},
	) {
		if (source.startsWith('key-file:'))
			throw new Error('Supply image info or fixed dimensions for saved files.');
		if (!byteRange || !isRemote(source) || this.assets.has(source))
			return super.getImageDimensions(source);
		return cachedResource(this.#dimensions, source, async () => {
			const request = this.downloads.fetch ?? globalThis.fetch;
			const response = await request(source, {
				headers: { Range: 'bytes=0-4095' },
			});
			if (response.status === 416) return super.getImageDimensions(source);
			if (!response.ok)
				throw new Error(
					`Failed to load PDF image (${response.status}): ${source}`,
				);
			const bytes = new Uint8Array(await response.arrayBuffer());
			// A server can ignore Range, or the entire image can fit in the range.
			if (
				response.status === 200 ||
				response.headers.get('Content-Range') ===
					`bytes 0-${bytes.length - 1}/${bytes.length}`
			) {
				return imageDimensions((await this.asset(source, bytes)).bytes);
			}
			try {
				return imageDimensions(bytes);
			} catch {
				// A JPEG frame can follow a large EXIF thumbnail or color profile.
				return super.getImageDimensions(source);
			}
		});
	}

	async serialize(firstFooter?: AuthoredNode) {
		this.diagnostics = { errors: [], warnings: [] };
		try {
			return await this.renderWithDecorations(
				this.diagnostics,
				{ renderPasses: 0, passes: [] },
				async (header, footer) => {
					this.#files = {};
					this.#resources = {};
					const prepared = await this.prepare(header, footer, firstFooter);
					if (!prepared) throw new Error(this.diagnostics.errors[0].message);
					return {
						document: prepared,
						resources: this.#resources,
						files: this.#files,
						...(await this.#fontFiles()),
						fontPreset: this.options.fontPreset ?? defaultFontPreset,
						styles: this.styles,
					};
				},
			);
		} finally {
			this.activePageSize = this.pageSize;
		}
	}
}
