import type { FontPreset } from './font-preset.ts';
import type { Headings } from './headings.ts';
import { type Length, points } from './length.ts';
import type { PageOptions } from './page-size.ts';
import type { CellDefaults } from './table.ts';
import {
	type AutoLinkBehavior,
	type ColorInput,
	DEFAULT_PAGE_MARGIN,
	type DocumentMetadata,
	type ListOptions,
	type PageMargins,
} from './types.ts';

export interface RendererOptions
	extends PageOptions,
		PageMargins,
		DocumentMetadata,
		ListOptions,
		CellDefaults {
	/** Base font size for text and scaled headings. Defaults to 12 pt. */
	fontSize?: Length;
	/** Default line spacing as a multiplier of the font size. Defaults to 1.2. */
	lineHeight?: number;
	headings?: Headings;
	autoLinkBehavior?: AutoLinkBehavior;
	/** Source Sans 3 subset. Use 'none' to skip all bundled font downloads. */
	fontPreset?: FontPreset;
	/** Fetch remote images, SVGs and custom fonts. Defaults to globalThis.fetch. */
	fetch?: (url: string, init?: RequestInit) => Promise<Response>;
	backgroundColor?: ColorInput;
	backgroundImage?: string | null;
}

export interface PageRenderContext {
	pageNumber: number;
	totalPages: number;
}

export function pageMargins(options: PageMargins) {
	const margin = options.margin ?? DEFAULT_PAGE_MARGIN;
	return {
		marginTop: points(options.marginTop ?? margin),
		marginRight: points(options.marginRight ?? margin),
		marginBottom: points(options.marginBottom ?? margin),
		marginLeft: points(options.marginLeft ?? margin),
	};
}
