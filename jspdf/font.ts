import type { FontNames } from '@depup/pdf-lib__standard-fonts';
import type { Diagnostic } from '../shared/layout-diagnostics.ts';
import type { Renderer } from './Renderer.ts';

export type PdfFont = ReturnType<Renderer['doc']['getFont']>;

export function fontMetrics(
	renderer: Renderer,
	size: number,
	factor = renderer.lineHeight,
) {
	const font = renderer.doc.getFont();
	const bounds = font.isStandardFont
		? renderer.standardFonts?.Font.load(font.postScriptName as FontNames)
				.FontBBox
		: undefined;
	const ascent = ((bounds?.[3] ?? font.metadata.ascender ?? 800) * size) / 1000;
	const descent =
		(-(bounds?.[1] ?? font.metadata.decender ?? -200) * size) / 1000;
	return {
		ascent,
		descent,
		lineAdvance: Math.max(size * factor, ascent + descent),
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
	// jsPDF's TTF encoder operates on UTF-16 code units, and does not
	// apply variation selectors or shape emoji sequences.
	if (
		/[\p{Surrogate}\p{Default_Ignorable_Code_Point}\u{10000}-\u{10FFFF}]/u.test(
			text,
		)
	)
		return false;
	const metadata = font.metadata;
	if (
		font.encoding === 'Identity-H' &&
		typeof metadata.characterToGlyph === 'function'
	) {
		return [...text].every(
			(char) => metadata.characterToGlyph(char.charCodeAt(0)) !== 0,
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
