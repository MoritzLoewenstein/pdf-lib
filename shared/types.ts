import type { HeadingLevel, Headings } from './headings.ts';
import type { Length } from './length.ts';
import type { PageOptions } from './page-size.ts';

export type RGBColor = [number, number, number];
export type RGBAColor = [number, number, number, number];
export type ColorInput = string | RGBColor | RGBAColor;

export type AutoLinkBehavior = 'link' | 'linkUnstyled' | 'none';
export type FontStyle = 'normal' | 'italic';
export type FontWeight = 'normal' | 'bold';
export interface FontFaceOptions {
	fontWeight?: FontWeight;
	fontStyle?: FontStyle;
}

export type TextDecorationLine =
	| 'none'
	| 'underline'
	| 'line-through'
	| 'underline line-through'
	| 'line-through underline';
export interface LinkStyle {
	color?: ColorInput;
	textDecorationLine?: TextDecorationLine;
}

export interface DocumentMetadata {
	title?: string;
	author?: string;
	/** Document language code, for example 'de' or 'en'. */
	language?: string;
}

export interface PageMargins {
	/** Default for all four page margins. Individual sides take precedence. */
	margin?: Length;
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
	| 'none';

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

export interface NodeSettings<Width = Length, Height = Length>
	extends BorderSettings,
		PaddingSettings {
	width?: Width;
	/** Maximum box width in points. Defaults to the active page's content width. */
	maxWidth?: Length;
	/** Omitted at page start. In a fixed-height Column, auto margins share free space. */
	marginTop?: Length | 'auto';
	/** Outside the box. Omitted at the end of a page. */
	marginBottom?: Length;
	fillLastPage?: boolean;
	backgroundColor?: ColorInput | null;
	link?: string | null;
	/** Explicit height in points. Omit to size to content. */
	height?: Height;
	minHeight?: Length;
	/** Share remaining space by weight, starting from a zero basis. */
	flex?: number;
	/** Growth weight after reserving basis sizes and gaps. Overrides flex. */
	flexGrow?: number;
	/** Starting main-axis size before growth. Children never shrink below their content height. */
	flexBasis?: Length;
	/** Override the parent container's cross-axis alignment. */
	alignSelf?: 'auto' | 'stretch' | 'flex-start' | 'center' | 'flex-end';
	/** Avoid a page break after the box when possible. Defaults to `auto`, or `avoid` for headings. */
	breakAfter?: 'auto' | 'avoid';
}

export interface EndOfDocumentBackground extends BorderSettings {
	backgroundColor?: ColorInput | null;
}

export interface ColumnSettings extends NodeSettings {
	/** Main-axis placement. Defaults to flex-start in columns and space-between in rows. */
	justifyContent?: 'space-between' | 'flex-start' | 'center' | 'flex-end';
	/** Cross-axis placement. Defaults to flex-start in columns and stretch in rows. */
	alignItems?: 'stretch' | 'flex-start' | 'center' | 'flex-end';
	/** Space between children, in addition to adjoining margins. */
	gap?: Length;
	/** Overrides gap between children or wrapped row lines. */
	rowGap?: Length;
	/** Allow page fragmentation (`auto`, the default) or keep the box intact (`avoid`). */
	breakInside?: 'auto' | 'avoid';
}

export interface PageSettings extends NodeSettings, PageOptions {}

export interface RowSettings extends ColumnSettings {
	/** Minimum horizontal space between adjacent columns, in points. */
	columnGap?: Length;
	flexWrap?: 'wrap' | 'nowrap';
}

export interface TextSettings
	extends NodeSettings<Length | 'fit-content'>,
		FontFaceOptions {
	/** Allow horizontal text to fragment (`auto`) or keep it intact (`avoid`, the default for headings). */
	breakInside?: 'auto' | 'avoid';
	headingLevel?: HeadingLevel;
	fontSize?: Length;
	fontFamily?: string;
	color?: ColorInput;
	textAlign?: 'left' | 'center' | 'right' | 'justify';
	/** Across the reading direction. Defaults to start, or center for sideways-lr. */
	alignContent?: 'start' | 'center' | 'end';
	writingMode?: 'horizontal-tb' | 'sideways-lr';
}

export interface ParagraphSettings extends NodeSettings {
	fontFamily?: string;
	fontSize?: Length;
	color?: ColorInput;
	linkStyle?: LinkStyle;
	textDecorationThickness?: Length;
	/** How to annotate bare HTTP(S) URLs. Inherits the renderer's default. */
	autoLinkBehavior?: AutoLinkBehavior;
	/** Unitless multiplier of the font size. */
	lineHeight?: number;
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
	headingStartLevel?: HeadingLevel;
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
	language?: string;
}

type Horizontal = 'left' | 'center' | 'right';
type Vertical = 'top' | 'center' | 'bottom';
type Percentage = `${number}%`;

export interface ImageSettings
	extends NodeSettings<Length | 'auto', Length | 'auto'> {
	type?: string;
	maxHeight?: Length;
	/** Size the artwork inside the content box. Flex images default to contain. */
	objectFit?: 'fill' | 'contain' | 'cover' | 'none' | 'scale-down';
	/** Alignment within the content box, defaulting to center. */
	objectPosition?:
		| Horizontal
		| Vertical
		| Percentage
		| `${Horizontal | Percentage} ${Vertical | Percentage}`
		| `${Vertical} ${Horizontal}`;
	/** Alternative text for the image in a tagged Typst PDF. */
	alt?: string;
}

/** SVG viewport sizing follows Image; artwork remains vector content. */
export interface SvgSettings extends ImageSettings {
	/** SVG does not accept a raster image format override. */
	type?: never;
}
