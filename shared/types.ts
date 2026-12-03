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

/** The `pt` suffix uses the same design units as numeric borderWidth. */
export type BorderShorthand = `${number}pt solid #${string}` | 'unset';

export interface BorderSettings {
	border?: BorderShorthand;
	/** Global width in design units. Defaults to 1. */
	borderWidth?: number;
	/** Global color. Defaults to black. */
	borderColor?: ColorInput;
	/** Without a style or shorthand, no border is drawn. */
	borderStyle?: 'solid';
	borderTop?: BorderShorthand;
	borderRight?: BorderShorthand;
	borderBottom?: BorderShorthand;
	borderLeft?: BorderShorthand;
	borderSides?: never;
}

export interface NodeSettings<Width = number | 'fit-content', Height = number>
	extends BorderSettings {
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
	fixedHeight?: never;
	breakPageAfter?: never;
	fillLastPage?: boolean;
	backgroundColor?: ColorInput | null;
	link?: string | null;
	/** Explicit height in design units. Omit to size to content. */
	height?: Height;
	minHeight?: number;
	fullHeight?: boolean;
	dontBreakAfter?: boolean;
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

export interface PageSettings extends NodeSettings {
	orientation?: 'portrait' | 'landscape';
	/** Ignored: a Page never fragments. */
	breakInside?: ColumnSettings['breakInside'];
}

export interface RowSettings extends ColumnSettings {
	justifyContent?: 'space-between' | 'flex-start';
	/** Minimum horizontal space between adjacent columns, in design units. */
	columnGap?: number;
	flexWrap?: 'wrap' | 'nowrap';
	justify?: never;
	wrap?: never;
	fillHeight?: boolean;
}

export interface TextSettings extends NodeSettings {
	/** Allow horizontal text to fragment (`auto`) or keep it intact (`avoid`, the default for headings). */
	breakInside?: 'auto' | 'avoid';
	headingLevel?: HeadingLevel;
	fontSize?: number;
	fontWeight?: string;
	fontFamily?: string;
	color?: ColorInput;
	font?: never;
	fontColor?: never;
	textAlign?: 'left' | 'center' | 'right' | 'justify';
	/** Across the reading direction. Defaults to top, or middle for bottom-to-top text. */
	verticalAlign?: 'top' | 'middle' | 'bottom';
	textOrientation?: 'horizontal' | 'bottom-to-top';
	width?: number | 'fit-content';
}

export interface ParagraphSettings extends NodeSettings {
	width?: number;
	fontFamily?: string;
	fontSize?: number;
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
	marginLeft?: number;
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
	image?: {
		marginTop?: number;
		marginBottom?: number;
		marginLeft?: number;
		marginRight?: number;
		maxWidth?: number;
		maxHeight?: number;
		/** Raster format fallback in jsPDF. Typst detects the format. */
		type?: string;
	};
	imageMarginY?: never;
	imageMarginTop?: never;
	imageMarginBottom?: never;
	imageType?: never;
	imageMaxWidth?: never;
	imageMaxHeight?: never;
	underlineThickness?: number;
	underlineLinks?: boolean;
	language?: string;
}

export interface ImageSettings
	extends NodeSettings<number | 'auto', number | 'auto'> {
	type?: string;
	maxHeight?: number;
	/** Alternative text for the image in a tagged Typst PDF. */
	alt?: string;
	altText?: never;
}

/** SVG viewport sizing follows Image; artwork remains vector content. */
export interface SvgSettings extends ImageSettings {
	/** SVG does not accept a raster image format override. */
	type?: never;
}
