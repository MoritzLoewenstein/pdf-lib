import type { FontPreset } from './font-preset.ts';
import type { Headings, TextBoxSettings } from './headings.ts';
import type { Length } from './length.ts';
import { resolveMargins } from './margins.ts';
import type { PageOptions } from './page-size.ts';
import type { CellDefaults } from './table.ts';
import {
	type AutoLinkBehavior,
	type BackgroundSettings,
	type ColorInput,
	DEFAULT_PAGE_MARGIN,
	type DocumentMetadata,
	type ListOptions,
	type PageMargins,
	type ParagraphStyle,
} from './types.ts';

export interface RendererOptions
	extends PageOptions,
		BackgroundSettings,
		TextBoxSettings,
		PageMargins,
		DocumentMetadata,
		ListOptions,
		CellDefaults {
	/** Base font size for text and scaled headings. Defaults to 12 pt. */
	fontSize?: Length;
	/** Baseline spacing as a multiplier of the font size. Minimum 1, default 1.4. */
	lineHeight?: number;
	paragraph?: ParagraphStyle;
	headings?: Headings;
	autoLinkBehavior?: AutoLinkBehavior;
	/** Source Sans 3 subset. Use 'none' to skip all bundled font downloads. */
	fontPreset?: FontPreset;
	/** Fetch remote images, SVGs and custom fonts. Defaults to globalThis.fetch. */
	fetch?: (url: string, init?: RequestInit) => Promise<Response>;
	backgroundColor?: ColorInput;
}

export interface PageRenderContext {
	pageNumber: number;
	totalPages: number;
}

export function pageMargins(options: PageMargins) {
	return resolveMargins(options, DEFAULT_PAGE_MARGIN);
}
