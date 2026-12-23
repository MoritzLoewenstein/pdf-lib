import type { FontNames } from '@depup/pdf-lib__standard-fonts';
import { type TextBoxSettings, textEdges } from '../shared/headings.ts';
import type { Diagnostic } from '../shared/layout-diagnostics.ts';
import type { Renderer } from './Renderer.ts';

type PdfFont = ReturnType<Renderer['doc']['getFont']>;

export function fontMetrics(
	renderer: Renderer,
	size: number,
	factor = renderer.lineHeight,
	settings?: TextBoxSettings,
) {
	const font = renderer.doc.getFont();
	const standard = font.isStandardFont
		? renderer.standardFonts?.Font.load(font.postScriptName as FontNames)
		: undefined;
	const bounds = standard?.FontBBox;
	const ascent = ((bounds?.[3] ?? font.metadata.ascender ?? 800) * size) / 1000;
	const descent =
		(-(bounds?.[1] ?? font.metadata.decender ?? -200) * size) / 1000;
	const edges = settings && textEdges(settings);
	const lineAdvance = size * factor;
	const halfLeading = (lineAdvance - ascent - descent) / 2;
	// Only trimmed edges use Typst's typographic metrics. jsPDF leaves the
	// OS/2 table in font units, unlike its normalized line metrics above.
	const { os2, head } = font.metadata;
	const scale = size / (head?.unitsPerEm ?? 1000);
	const height =
		edges?.top === 'cap-height'
			? (standard?.CapHeight ?? os2?.capHeight)
			: edges?.top === 'x-height'
				? (standard?.XHeight ?? os2?.xHeight)
				: undefined;
	const top = height > 0 ? height : os2?.ascent;
	const bottom = os2?.descent < 0 ? -os2.descent * scale : descent;
	return {
		ascent: !edges?.top ? ascent + halfLeading : top > 0 ? top * scale : ascent,
		descent: !edges?.bottom
			? descent + halfLeading
			: edges.bottom === 'baseline'
				? 0
				: bottom,
		lineAdvance,
	};
}

export function warnMissingGlyph(warnings?: Diagnostic[]) {
	if (warnings && !warnings.some((w) => w.code === 'missing-glyph')) {
		warnings.push({
			code: 'missing-glyph',
			message:
				'A font cannot encode all characters. Supply a font with the required glyphs.',
		});
	}
}

export function canEncode(font: PdfFont, text: string): boolean {
	// A cmap entry alone cannot guarantee shaping for variation selectors or ZWJ.
	if (/[\p{Surrogate}\p{Default_Ignorable_Code_Point}]/u.test(text))
		return false;
	const metadata = font.metadata;
	if (
		font.encoding === 'Identity-H' &&
		typeof metadata.characterToGlyph === 'function'
	) {
		return [...text].every(
			(char) => metadata.characterToGlyph(char.codePointAt(0)) !== 0,
		);
	}
	if (font.encoding === 'WinAnsiEncoding') {
		const encoding = metadata.Unicode?.encoding?.WinAnsiEncoding;
		return [...text].every((char) => {
			const code = char.charCodeAt(0);
			return (
				(code >= 32 && code <= 126) ||
				(code >= 160 && code <= 255) ||
				Boolean(encoding?.[code])
			);
		});
	}
	// An unknown encoding is not a coverage guarantee. Keep plain ASCII.
	return /^[\x20-\x7E]+$/.test(text);
}
