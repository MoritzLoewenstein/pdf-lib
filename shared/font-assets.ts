export const bundledFontFamily = 'Source Sans 3';
export type FontPreset = 'latin-greek' | 'latin-cyrillic' | 'full' | 'none';
export const defaultFontPreset: FontPreset = 'latin-greek';

/** Variable font faces for Typst: 2 files, all weights 200–900 via fvar axis. */
export const typstFontFaces = {
	'latin-greek': {
		normal: () => import('../fonts/variable.ts'),
		italic: () => import('../fonts/variable-italic.ts'),
	},
	'latin-cyrillic': {
		normal: () => import('../fonts/variable-latin-cyrillic.ts'),
		italic: () => import('../fonts/variable-italic-latin-cyrillic.ts'),
	},
	full: {
		normal: () => import('../fonts/variable-full.ts'),
		italic: () => import('../fonts/variable-italic-full.ts'),
	},
};

/** Static faces for jsPDF and for filling gaps when a custom face replaces a Typst variable font. */
export const staticFontFaces = {
	'latin-greek': {
		normal: () => import('../fonts/normal.ts'),
		bold: () => import('../fonts/bold.ts'),
		italic: () => import('../fonts/italic.ts'),
		bolditalic: () => import('../fonts/bolditalic.ts'),
	},
	'latin-cyrillic': {
		normal: () => import('../fonts/normal-latin-cyrillic.ts'),
		bold: () => import('../fonts/bold-latin-cyrillic.ts'),
		italic: () => import('../fonts/italic-latin-cyrillic.ts'),
		bolditalic: () => import('../fonts/bolditalic-latin-cyrillic.ts'),
	},
	full: {
		normal: () => import('../fonts/normal-full.ts'),
		bold: () => import('../fonts/bold-full.ts'),
		italic: () => import('../fonts/italic-full.ts'),
		bolditalic: () => import('../fonts/bolditalic-full.ts'),
	},
};
