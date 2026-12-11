import type { FontFaceOptions } from '../shared/types.ts';

/** jsPDF selects weight and style together with one face name. */
export function fontFace({ fontWeight, fontStyle }: FontFaceOptions) {
	if (fontWeight === 'bold')
		return fontStyle === 'italic' ? 'bolditalic' : 'bold';
	return fontStyle ?? 'normal';
}
