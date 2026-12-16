import { cachedResource, type DownloadTracker, isRemote } from './download.ts';
import { bundledFontFamily } from './font-preset.ts';
import { loadFont } from './font-source.ts';
import { type Diagnostic, FontSelectionError } from './layout-diagnostics.ts';
import type { FontFaceOptions } from './types.ts';

/** jsPDF selects weight and style together with one face name. */
export function fontFace({ fontWeight, fontStyle }: FontFaceOptions) {
	if (fontWeight === 'bold')
		return fontStyle === 'italic' ? 'bolditalic' : 'bold';
	return fontStyle ?? 'normal';
}

function familyNames(names: DataView) {
	const decoder = new TextDecoder('utf-16be');
	const records = new Map<number, string>();
	for (let i = 0; i < names.getUint16(2); i++) {
		const record = 6 + i * 12;
		const platform = names.getUint16(record);
		const id = names.getUint16(record + 6);
		if ((platform !== 3 && platform !== 0) || (id !== 1 && id !== 16)) continue;
		if (records.has(id) && names.getUint16(record + 4) !== 0x409) continue;
		const start = names.getUint16(4) + names.getUint16(record + 10);
		const length = names.getUint16(record + 8);
		if (start + length > names.byteLength) continue;
		const value = decoder
			.decode(new Uint8Array(names.buffer, names.byteOffset + start, length))
			.trim();
		if (value) records.set(id, value);
	}
	const family = records.get(16) ?? records.get(1);
	if (!family) throw new Error('Font has no Unicode family name.');
	// Typst groups faces by the legacy family without style suffixes (e.g. Source Sans 3 ExtraLight).
	const typstFamily = (records.get(1) ?? family)
		.replace(/^\.+/, '')
		.replace(
			/(?:[ _-](?:(?:extra|semi|demi|ultra)[ _-]?)?(?:normal|thin|light|regular|medium|bold|black|heavy|italic|oblique|condensed|narrow|expanded|vf|var|variable))+$/i,
			'',
		);
	return { family, typstFamily };
}

/** Table offsets are relative to the file, even for faces in a collection. */
function fontTables(bytes: Uint8Array, offset = 0) {
	const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	if (
		bytes.length < offset + 12 ||
		(data.getUint32(offset) !== 0x10000 &&
			data.getUint32(offset) !== 0x4f54544f) // OTTO
	) {
		throw new Error('Expected a single TrueType or OpenType font.');
	}
	const tables = new Map<string, DataView>();
	for (let i = 0; i < data.getUint16(offset + 4); i++) {
		const entry = offset + 12 + 16 * i;
		if (entry + 16 > bytes.length) throw new Error('Invalid font directory.');
		const start = data.getUint32(entry + 8);
		const length = data.getUint32(entry + 12);
		if (start + length > bytes.length) throw new Error('Invalid font table.');
		tables.set(
			String.fromCharCode(...bytes.subarray(entry, entry + 4)),
			new DataView(bytes.buffer, bytes.byteOffset + start, length),
		);
	}
	return tables;
}

export function typstFontInfo(bytes: Uint8Array) {
	const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const collection = data.getUint32(0) === 0x74746366; // ttcf
	const count = collection ? data.getUint32(8) : 1;
	const faces = [];
	for (let i = 0; i < count; i++) {
		const offset = collection ? data.getUint32(12 + 4 * i) : 0;
		faces.push(faceInfo(fontTables(bytes, offset)));
	}
	return faces;
}

async function loadFontFace(
	source: string | Uint8Array,
	downloads: DownloadTracker,
) {
	const bytes = await loadFont(source, downloads);
	return { ...faceInfo(fontTables(bytes)), bytes };
}

function faceInfo(tables: Map<string, DataView>) {
	const names = tables.get('name');
	const os2 = tables.get('OS/2');
	const head = tables.get('head');
	if (!names || !head || !os2)
		throw new Error('Missing required font metadata.');
	const flags = os2.getUint16(62);
	const bold = os2.getUint16(4) >= 600 || Boolean(flags & 0x20);
	const italic = Boolean(flags & 0x201 || head.getUint16(44) & 2);
	const variations = tables.get('fvar');
	const axes = new Set<string>();
	if (variations) {
		const start = variations.getUint16(4);
		const stride = variations.getUint16(10);
		const count = variations.getUint16(8);
		if (stride < 20 || start + count * stride > variations.byteLength)
			throw new Error('Invalid font variation axes.');
		for (let i = 0; i < count; i++) {
			const offset = variations.byteOffset + start + stride * i;
			axes.add(
				String.fromCharCode(...new Uint8Array(variations.buffer, offset, 4)),
			);
		}
	}
	const fontWeight = bold ? 'bold' : 'normal';
	const fontStyle = italic ? 'italic' : 'normal';
	const weights = axes.has('wght')
		? (['normal', 'bold'] as const)
		: ([fontWeight] as const);
	const styles =
		axes.has('ital') || axes.has('slnt')
			? (['normal', 'italic'] as const)
			: ([fontStyle] as const);
	return {
		...familyNames(names),
		fontWeight,
		fontStyle,
		variable: !!variations,
		variants: weights.flatMap((fontWeight) =>
			styles.map((fontStyle) => fontFace({ fontWeight, fontStyle })),
		),
	} as const;
}

export class FontFamilies {
	#faces = new Map<string, Map<string, string>>();
	#remote = new Map<string, ReturnType<typeof loadFontFace>>();

	async load(
		source: string | Uint8Array,
		options: { fontFamily?: string },
		downloads: DownloadTracker,
	) {
		if ('fontWeight' in options || 'fontStyle' in options) {
			throw new Error(
				'addFont() detects the face automatically. Set fontWeight and fontStyle on the text instead.',
			);
		}
		const load = () => loadFontFace(source, downloads);
		const face = await (typeof source === 'string' && isRemote(source)
			? cachedResource(this.#remote, source, load)
			: load());
		return { ...face, name: options.fontFamily ?? face.family };
	}

	add(face: Awaited<ReturnType<FontFamilies['load']>>) {
		for (const key of face.variants) {
			const families = this.#faces.get(key) ?? new Map<string, string>();
			families.set(face.name, face.typstFamily);
			this.#faces.set(key, families);
		}
	}

	warnFallbackOverride(warnings: Diagnostic[], embedded?: Iterable<string>) {
		const overrides = new Set(embedded);
		for (const [variant, families] of this.#faces) {
			if (families.has(bundledFontFamily)) overrides.add(variant);
		}
		if (overrides.size) {
			warnings.push({
				code: 'fallback-font-overridden',
				message: `Supplied fonts override the ${bundledFontFamily} fallback (${[...overrides].join(', ')}). Missing glyphs may not render.`,
			});
		}
	}

	defaultName(face: FontFaceOptions, warnings?: Diagnostic[]) {
		const families = this.#faces.get(fontFace(face));
		if (families?.size === 1) return [...families.keys()][0];
		if (families && warnings) {
			const { fontWeight = 'normal', fontStyle = 'normal' } = face;
			const message = `Multiple families match fontWeight: ${fontWeight}, fontStyle: ${fontStyle}: ${[...families.keys()].join(', ')}. Using ${bundledFontFamily}. Set fontFamily to choose explicitly.`;
			if (!warnings.some((warning) => warning.message === message)) {
				warnings.push({ code: 'ambiguous-font-family', message });
			}
		}
		return bundledFontFamily;
	}
	// Paragraphs need base metrics even when every run uses a non-regular face.
	baseFamily() {
		return (this.#faces.get('normal') ?? this.#faces.values().next().value)
			?.values()
			.next().value;
	}

	requireFamily(
		name: string | undefined,
		face: FontFaceOptions,
		embedded = false,
	) {
		const style = fontFace(face);
		const families = this.#faces.get(style);
		if (name) {
			if (families?.has(name)) return name;
			if (embedded && families) {
				for (const family of families.values()) {
					if (family.toLowerCase() === name.toLowerCase()) return family;
				}
			}
		} else if (families) {
			if (families.size === 1) return [...families.keys()][0];
			throw new FontSelectionError(
				`Multiple families match ${style}: ${[...families.keys()].join(', ')}. Set fontFamily explicitly.`,
				'ambiguous-font-family',
			);
		}
		throw new FontSelectionError(
			`No ${style} font${name ? ` for "${name}"` : ''}. Register it with addFont() before measuring or rendering.`,
			'missing-font-family',
		);
	}

	embeddedName(face: FontFaceOptions, name: string) {
		const exact = this.#faces.get(fontFace(face))?.get(name);
		if (exact) return exact;
		if (name === bundledFontFamily) return name;
		// A known family may not have the exact face. Let Typst select its closest variant.
		for (const families of this.#faces.values()) {
			const family = families.get(name);
			if (family) return family;
		}
		return name;
	}
}
