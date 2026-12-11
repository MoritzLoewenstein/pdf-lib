import type { HeadingLevel, Headings } from './headings.ts';
import type { Length } from './length.ts';
import type { PageOptions } from './page-size.ts';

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

export interface PageMargins {
	marginTop?: Length;
	marginRight?: Length;
	marginBottom?: Length;
	marginLeft?: Length;
}

export const DEFAULT_PAGE_MARGIN = 36;
export const DEFAULT_DECORATION_MARGIN = 12;
export const DEFAULT_FONT_SIZE = 12;

export interface HeaderOptions {
	height?: Length;
	marginBottom?: Length;
}

export interface FooterOptions {
	height?: Length;
	marginTop?: Length;
}

export interface PageBreakSettings {
	/** Skip an empty page boundary, like Typst's weak pagebreak. Defaults to true. */
	skipIfEmpty?: boolean;
}

/** A solid border with an explicit absolute length and a hex color. */
export type BorderShorthand =
	| `${Exclude<Length, number>} solid #${string}`
	| 'unset';

export interface BorderSettings {
	border?: BorderShorthand;
	/** Global width in points. Defaults to 1. */
	borderWidth?: Length;
	/** Global color. Defaults to black. */
	borderColor?: ColorInput;
	/** Without a style or shorthand, no border is drawn. */
	borderStyle?: 'solid';
	/** Default outer radius for all four corners. Defaults to 0. */
	borderRadius?: Length;
	borderTopLeftRadius?: Length;
	borderTopRightRadius?: Length;
	borderBottomRightRadius?: Length;
	borderBottomLeftRadius?: Length;
	borderTop?: BorderShorthand;
	borderRight?: BorderShorthand;
	borderBottom?: BorderShorthand;
	borderLeft?: BorderShorthand;
}

export interface PaddingSettings {
	/** Default for all four sides; a side-specific value takes precedence. */
	padding?: Length;
	paddingLeft?: Length;
	paddingRight?: Length;
	paddingTop?: Length;
	paddingBottom?: Length;
}

export interface NodeSettings<Width = Length | 'fit-content', Height = Length>
	extends BorderSettings,
		PaddingSettings {
	width?: Width;
	/** Maximum box width in points. Defaults to the active page's content width. */
	maxWidth?: Length;
	/** Outside the box. Omitted at the start of a page. */
	marginTop?: Length;
	/** Outside the box. Omitted at the end of a page. */
	marginBottom?: Length;
	// Reject the removed options even though custom settings are allowed below.
	paddingX?: never;
	paddingY?: never;
	fixedHeight?: never;
	breakPageAfter?: never;
	dontBreakAfter?: never;
	fillLastPage?: boolean;
	backgroundColor?: ColorInput | null;
	link?: string | null;
	/** Explicit height in points. Omit to size to content. */
	height?: Height;
	minHeight?: Length;
	fullHeight?: boolean;
	/** Avoid a page break after the box when possible. Defaults to `auto`, or `avoid` for headings. */
	breakAfter?: 'auto' | 'avoid';
	floatBottom?: boolean;
	// biome-ignore lint/suspicious/noExplicitAny: Keep extensible node settings compatible with existing consumers.
	[key: string]: any;
}

export interface EndOfDocumentBackground extends BorderSettings {
	backgroundColor?: ColorInput | null;
}

export interface ColumnSettings extends NodeSettings {
	/** Allow page fragmentation (`auto`, the default) or keep the box intact (`avoid`). */
	breakInside?: 'auto' | 'avoid';
}

export interface PageSettings extends NodeSettings, PageOptions {
	/** Ignored: a Page never fragments. */
	breakInside?: ColumnSettings['breakInside'];
}

export interface RowSettings extends ColumnSettings {
	justifyContent?: 'space-between' | 'flex-start';
	/** Minimum horizontal space between adjacent columns, in points. */
	columnGap?: Length;
	flexWrap?: 'wrap' | 'nowrap';
	justify?: never;
	wrap?: never;
	fillHeight?: boolean;
}

export interface TextSettings extends NodeSettings {
	/** Allow horizontal text to fragment (`auto`) or keep it intact (`avoid`, the default for headings). */
	breakInside?: 'auto' | 'avoid';
	headingLevel?: HeadingLevel;
	fontSize?: Length;
	fontWeight?: string;
	fontFamily?: string;
	color?: ColorInput;
	font?: never;
	fontColor?: never;
	textAlign?: 'left' | 'center' | 'right' | 'justify';
	/** Across the reading direction. Defaults to top, or middle for bottom-to-top text. */
	verticalAlign?: 'top' | 'middle' | 'bottom';
	textOrientation?: 'horizontal' | 'bottom-to-top';
	width?: Length | 'fit-content';
}

export interface ParagraphSettings extends NodeSettings {
	width?: Length;
	fontFamily?: string;
	fontSize?: Length;
	color?: ColorInput;
	font?: never;
	fontColor?: never;
	linkColor?: ColorInput;
	/** How to annotate bare HTTP(S) URLs. Inherits the renderer's default. */
	autoLinkBehavior?: AutoLinkBehavior;
	/** Unitless multiplier of the font size. */
	lineHeight?: number;
	lineHeightMultiplier?: never;
	textAlign?: 'left' | 'justify';
}

export interface ListStyle {
	/** Horizontal inset before the markers, relative to the containing flow. */
	marginLeft?: Length;
	/** Extra vertical spacing between sibling items. */
	gap?: Length;
}

export interface ListOptions {
	orderedList?: ListStyle;
	unorderedList?: ListStyle;
}

export interface ListSettings extends ParagraphSettings, ListOptions {}

export interface DeltaSettings extends ListSettings {
	/** Override the bundled fallback font. jsPDF requires a registered Identity-H TrueType family. */
	fallbackFont?: string;
	/** Override Quill heading styles by level. Sizes and margins use points. */
	headings?: Headings;
	/** Output level for Quill H1 (default 1). Other headings shift by the same amount, capped at H6. */
	headingLevelMax?: HeadingLevel;
	image?: {
		marginTop?: Length;
		marginBottom?: Length;
		marginLeft?: Length;
		marginRight?: Length;
		maxWidth?: Length;
		maxHeight?: Length;
		/** Raster format fallback in jsPDF. Typst detects the format. */
		type?: string;
	};
	imageMarginY?: never;
	imageMarginTop?: never;
	imageMarginBottom?: never;
	imageType?: never;
	imageMaxWidth?: never;
	imageMaxHeight?: never;
	underlineThickness?: Length;
	underlineLinks?: boolean;
	language?: string;
}

export interface ImageSettings
	extends NodeSettings<Length | 'auto', Length | 'auto'> {
	type?: string;
	maxHeight?: Length;
	/** Alternative text for the image in a tagged Typst PDF. */
	alt?: string;
	altText?: never;
}

/** SVG viewport sizing follows Image; artwork remains vector content. */
export interface SvgSettings extends ImageSettings {
	/** SVG does not accept a raster image format override. */
	type?: never;
}
