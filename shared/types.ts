import type { HeadingLevel, Headings } from './headings.ts';

export type RGBColor = [number, number, number];
export type RGBAColor = [number, number, number, number];
export type ColorInput = string | RGBColor | RGBAColor;

export type AutoLinkBehavior = 'link' | 'linkUnstyled' | 'none';

export interface DocumentMetadata {
	title?: string;
	author?: string;
	/** Document language code, for example 'de' or 'en'. */
	language?: string;
}

export interface PageInsets {
	insetTop?: number;
	insetRight?: number;
	insetBottom?: number;
	insetLeft?: number;
}

export const DEFAULT_PAGE_INSET = 36;
export const DEFAULT_DECORATION_MARGIN = 12;

export interface HeaderOptions {
	height?: number;
	marginBottom?: number;
}

export interface FooterOptions {
	height?: number;
	marginTop?: number;
}

export interface PageBreakSettings {
	/** Skip an empty page boundary, like Typst's weak pagebreak. Defaults to true. */
	skipIfEmpty?: boolean;
}

export interface BorderSettings {
	width: number;
	color: ColorInput;
}

export type BorderSide = 'top' | 'right' | 'bottom' | 'left';

export interface NodeSettings<Width = number | 'fit-content'> {
	width?: Width;
	/** Maximum box width in design units. Defaults to the active page's content width. */
	maxWidth?: number;
	/** Outside the box. Omitted at the start of a page. */
	marginTop?: number;
	/** Outside the box. Omitted at the end of a page. */
	marginBottom?: number;
	paddingLeft?: number;
	paddingRight?: number;
	paddingTop?: number;
	paddingBottom?: number;
	// Reject the removed options even though custom settings are allowed below.
	paddingX?: never;
	paddingY?: never;
	border?: BorderSettings;
	borderSides?: BorderSide[];
	fillLastPage?: boolean;
	backgroundColor?: ColorInput | null;
	link?: string | null;
	fixedHeight?: number;
	minHeight?: number;
	fullHeight?: boolean;
	dontBreakAfter?: boolean;
	breakPageAfter?: boolean;
	floatBottom?: boolean;
	// biome-ignore lint/suspicious/noExplicitAny: Keep extensible node settings compatible with existing consumers.
	[key: string]: any;
}

export interface EndOfDocumentBackground {
	backgroundColor?: ColorInput | null;
	border?: BorderSettings;
}

export interface ColumnSettings extends NodeSettings {
	/** Allow page fragmentation (`auto`, the default) or keep the box intact (`avoid`). */
	breakInside?: 'auto' | 'avoid';
}

export interface PageSettings extends NodeSettings {
	orientation?: 'portrait' | 'landscape';
	/** Ignored: a Page never fragments. */
	breakInside?: ColumnSettings['breakInside'];
}

export interface RowSettings extends ColumnSettings {
	justify?: 'space-between' | 'flex-start';
	/** Minimum horizontal space between adjacent columns, in design units. */
	columnGap?: number;
	wrap?: boolean;
	fillHeight?: boolean;
}

export interface TextSettings extends NodeSettings {
	/** Allow horizontal text to fragment (`auto`) or keep it intact (`avoid`, the default for headings). */
	breakInside?: 'auto' | 'avoid';
	headingLevel?: HeadingLevel;
	fontSize?: number;
	fontWeight?: string;
	font?: string;
	fontColor?: ColorInput;
	textAlign?: 'left' | 'center' | 'right' | 'justify';
	/** Across the reading direction. Defaults to top, or middle for bottom-to-top text. */
	verticalAlign?: 'top' | 'middle' | 'bottom';
	textOrientation?: 'horizontal' | 'bottom-to-top';
	width?: number | 'fit-content';
}

export interface ParagraphSettings extends NodeSettings {
	width?: number;
	font?: string;
	fontSize?: number;
	fontColor?: ColorInput;
	linkColor?: ColorInput;
	/** How to annotate bare HTTP(S) URLs. Inherits the renderer's default. */
	autoLinkBehavior?: AutoLinkBehavior;
	lineHeightMultiplier?: number;
	textAlign?: 'left' | 'justify';
}

export interface ListStyle {
	/** Horizontal inset before the markers, relative to the containing flow. */
	indent?: number;
	/** Extra vertical spacing between sibling items. */
	gap?: number;
}

export interface ListOptions {
	orderedList?: ListStyle;
	unorderedList?: ListStyle;
}

export interface ListSettings extends ParagraphSettings, ListOptions {}

export interface DeltaSettings extends ListSettings {
	/** Override the bundled fallback font. jsPDF requires a registered Identity-H TrueType family. */
	fallbackFont?: string;
	/** Override Quill heading styles by level. Sizes and margins use design units. */
	headings?: Headings;
	/** Output level for Quill H1 (default 1). Other headings shift by the same amount, capped at H6. */
	headingLevelMax?: HeadingLevel;
	imageMarginY?: number;
	imageMarginTop?: number;
	imageMarginBottom?: number;
	imageType?: string;
	imageMaxWidth?: number;
	imageMaxHeight?: number;
	underlineThickness?: number;
	underlineLinks?: boolean;
	language?: string;
}

export interface ImageSettings extends NodeSettings<number | 'auto'> {
	type?: string;
	height?: number | 'auto';
	maxHeight?: number;
	/** Alternative text for the image in a tagged Typst PDF. */
	altText?: string;
}

/** SVG viewport sizing follows Image; artwork remains vector content. */
export interface SvgSettings extends ImageSettings {
	/** SVG does not accept a raster image format override. */
	type?: never;
}
