import type { FontPreset } from './font-assets.ts';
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
	headings?: Headings;
	autoLinkBehavior?: AutoLinkBehavior;
	fontPreset?: FontPreset;
	backgroundColor?: ColorInput;
	backgroundImage?: string | null;
}

export interface PageRenderContext {
	pageNumber: number;
	totalPages: number;
}

export interface SaveOptions {
	/** Open the PDF in a new browser tab instead of downloading it. */
	debug?: boolean;
}

export function pageMargins(options: PageMargins) {
	return {
		marginTop: points(options.marginTop ?? DEFAULT_PAGE_MARGIN),
		marginRight: points(options.marginRight ?? DEFAULT_PAGE_MARGIN),
		marginBottom: points(options.marginBottom ?? DEFAULT_PAGE_MARGIN),
		marginLeft: points(options.marginLeft ?? DEFAULT_PAGE_MARGIN),
	};
}
