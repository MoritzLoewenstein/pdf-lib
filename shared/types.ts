import type { LinkFactory } from './contents.ts';
import type { HeadingLevel, Headings, TextBoxSettings } from './headings.ts';
import type { BoxLengths, Gap, Length, Percentage } from './length.ts';
import type { PageOptions } from './page-size.ts';
import type { ReferencePart } from './reference.ts';

export type RGBColor = readonly [number, number, number];
export type RGBAColor = readonly [number, number, number, number];
export type ColorInput = `#${string}` | RGBColor | RGBAColor;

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
	/** BCP 47 language tag for metadata and hyphenation, e.g. 'de' or 'en-GB'. */
	lang?: string;
}

export interface PageMargins {
	/** One length, vertical/horizontal or top/right/bottom/left. Individual sides override it. */
	margin?: BoxLengths;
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
	`${Exclude<Length, number>} solid #${string}` | 'none';

export interface BorderSettings {
	border?: BorderShorthand;
	/** Global width in points. Defaults to 1. */
	borderWidth?: Length;
	/** Global color. Defaults to black. */
	borderColor?: ColorInput;
	/** Without a style or shorthand, no border is drawn. */
	borderStyle?: 'solid';
	/** One radius, two diagonal pairs or four corners clockwise from top left. */
	borderRadius?: BoxLengths;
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
	/** One length, vertical/horizontal or top/right/bottom/left. Individual sides override it. */
	padding?: BoxLengths;
	paddingLeft?: Length;
	paddingRight?: Length;
	paddingTop?: Length;
	paddingBottom?: Length;
}

type Offset = Length | Percentage;
type SizeComponent = Offset | 'auto';
type PositionX = Horizontal | Offset;
type PositionY = Vertical | Offset;

export interface BackgroundSettings {
	backgroundColor?: ColorInput | null;
	/** Raster source as for Image. Defaults to intrinsic size, repeated from the top left. */
	backgroundImage?: string | null;
	/** Relative to the padding box. One value centers the omitted axis. */
	backgroundPosition?:
		| PositionX
		| PositionY
		| `${Exclude<PositionX, number>} ${Exclude<PositionY, number>}`
		| `${Vertical} ${Horizontal}`
		| readonly [PositionX, PositionY];
	backgroundPositionX?: PositionX;
	backgroundPositionY?: PositionY;
	/** One value sets width, preserving the intrinsic aspect ratio. */
	backgroundSize?:
		| 'cover'
		| 'contain'
		| SizeComponent
		| `${Exclude<SizeComponent, number>} ${Exclude<SizeComponent, number>}`
		| readonly [SizeComponent, SizeComponent];
	backgroundRepeat?: 'repeat' | 'no-repeat' | 'repeat-x' | 'repeat-y';
}

export interface NodeSettings<
	Width = Length | Percentage | 'auto',
	Height = Length,
> extends BorderSettings,
		BackgroundSettings,
		PaddingSettings {
	width?: Width;
	/** Percentages use the parent's inner width. Defaults to the active page's content width. */
	maxWidth?: Length | Percentage;
	/** Omitted at page start. In a fixed-height Column, auto margins share free space. */
	marginTop?: Length | 'auto';
	/** Outside the box. Omitted at the end of a page. */
	marginBottom?: Length;
	fillLastPage?: boolean;
	/** Unique target without #. Set null to exclude a heading from automatic contents. */
	id?: string | null;
	/** Absolute URL or a local fragment such as #overview. */
	href?: string;
	/** Explicit height in points. Omit to size to content. */
	height?: Height;
	minHeight?: Length;
	/** Share remaining space by weight, starting from a zero basis. */
	flex?: number;
	/** Growth weight after reserving basis sizes and gaps. Overrides flex. */
	flexGrow?: number;
	/** Starting main-axis size before growth. Children never shrink below their content height. */
	flexBasis?: Length | Percentage;
	/** Override the parent container's cross-axis alignment. */
	alignSelf?: 'auto' | 'stretch' | 'start' | 'center' | 'end';
	/** Avoid a page break after the box when possible. Defaults to `auto`, or `avoid` for headings. */
	breakAfter?: 'auto' | 'avoid';
}

interface ContainerSettings
	extends NodeSettings<Length | Percentage | 'auto' | 'fit-content'> {
	/** Main-axis placement. Defaults to start in columns and space-between in rows. */
	justifyContent?: 'space-between' | 'start' | 'center' | 'end';
	/** Cross-axis placement. Defaults to start in columns and stretch in rows. */
	alignItems?: 'stretch' | 'start' | 'center' | 'end';
	/** Allow page fragmentation (`auto`, the default) or keep the box intact (`avoid`). */
	breakInside?: 'auto' | 'avoid';
}

/** Vertical space between children. Specify either gap or rowGap. */
type VerticalGap =
	{ gap?: Length; rowGap?: never } | { gap?: never; rowGap?: Length };

export type ColumnSettings = ContainerSettings & VerticalGap;

export type PageSettings = Omit<
	ContainerSettings,
	| 'width'
	| 'marginTop'
	| 'marginBottom'
	| 'breakInside'
	| 'breakAfter'
	| 'flex'
	| 'flexGrow'
	| 'flexBasis'
	| 'alignSelf'
> &
	VerticalGap &
	PageOptions & {
		width?: Length;
	};

export interface RowSettings extends ContainerSettings {
	/** One length or row gap followed by column gap. */
	gap?: Gap;
	/** Overrides gap between wrapped lines. */
	rowGap?: Length;
	/** Minimum horizontal space between adjacent columns, in points. */
	columnGap?: Length;
	flexWrap?: 'wrap' | 'nowrap';
}

export interface TextSettings
	extends NodeSettings<Length | Percentage | 'fit-content'>,
		TextBoxSettings,
		FontFaceOptions {
	/** Allow horizontal text to fragment (`auto`) or keep it intact (`avoid`, the default for headings). */
	breakInside?: 'auto' | 'avoid';
	headingLevel?: HeadingLevel;
	/** @internal */
	linkFactory?: LinkFactory;
	/** @internal */
	linkTarget?: `#${string}`;
	/** @internal */
	linkSample?: string;
	/** @internal */
	pageParts?: readonly ReferencePart[];
	/** @internal */
	wrapReferences?: boolean;
	/** Extra distance between letters, in points or an absolute length. */
	letterSpacing?: Length;
	whiteSpace?: 'normal' | 'nowrap';
	/** Truncate at the fixed height, line clamp or unwrapped width. */
	textOverflow?: 'clip' | 'ellipsis';
	/** Maximum visible lines, including explicit breaks. Defaults to ellipsis unless textOverflow is 'clip'. */
	lineClamp?: number;
	textTransform?: 'none' | 'uppercase' | 'lowercase' | 'capitalize';
	lang?: string;
	fontSize?: Length;
	/** Unitless baseline spacing, at least 1. */
	lineHeight?: number;
	fontFamily?: string;
	color?: ColorInput;
	textAlign?: 'left' | 'center' | 'right' | 'justify';
	/** Across the reading direction. Defaults to start, or center for sideways-lr. */
	alignContent?: 'start' | 'center' | 'end';
	writingMode?: 'horizontal-tb' | 'sideways-lr';
}

export interface ParagraphSettings extends NodeSettings {
	lang?: string;
	fontFamily?: string;
	fontSize?: Length;
	color?: ColorInput;
	linkStyle?: LinkStyle;
	textDecorationThickness?: Length;
	/** How to annotate bare HTTP(S) URLs. Inherits the renderer's default. */
	autoLinkBehavior?: AutoLinkBehavior;
	/** Unitless multiplier of the font size, at least 1. */
	lineHeight?: number;
	textAlign?: 'left' | 'center' | 'right' | 'justify';
}

export interface ParagraphStyle {
	marginTop?: Length;
	marginBottom?: Length;
}

export interface ListStyle {
	/** Horizontal inset before the markers, relative to the containing flow. */
	paddingLeft?: Length;
	/** Extra vertical spacing between sibling items. */
	gap?: Length;
}

export interface ListOptions {
	orderedList?: ListStyle;
	unorderedList?: ListStyle;
}

export interface ListSettings extends ParagraphSettings, ListStyle {}

export interface DeltaSettings extends ParagraphSettings, ListOptions {
	paragraph?: ParagraphStyle;
	/** Override the bundled fallback font. jsPDF requires a registered Identity-H TrueType family. */
	fallbackFont?: string;
	/** Override Quill heading styles by level. Sizes and margins use points. */
	headings?: Headings;
	/** Output level for Quill H1 (default 1). Other headings shift by the same amount, capped at H6. */
	headingStartLevel?: HeadingLevel;
	image?: PageMargins & {
		maxWidth?: Length;
		maxHeight?: Length;
	};
}

type Horizontal = 'left' | 'center' | 'right';
type Vertical = 'top' | 'center' | 'bottom';
type RasterInfo = ReturnType<typeof import('./image-source.ts').rasterInfo>;

export interface ImageSettings
	extends NodeSettings<Length | Percentage | 'auto', Length | 'auto'> {
	/** Displayed intrinsic dimensions, already corrected for EXIF orientation (default 1). */
	info?: Omit<RasterInfo, 'orientation'> & {
		orientation?: RasterInfo['orientation'];
	};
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
	/** Alternative text in a tagged Typst PDF. In PDF/UA-1, use '' for decorative images. */
	alt?: string;
}

/** SVG viewport sizing follows Image; artwork remains vector content. */
export type SvgSettings = ImageSettings;
