import { Encodings, Font, FontNames } from '@depup/pdf-lib__standard-fonts';
import {
	autoLinkSegments,
	type DeltaAttributes,
	type DeltaOperation,
	deltaBlocks,
	deltaDimension,
	deltaHeadingLevel,
	type ParsedImageBlock,
	type ParsedLineBlock,
	type parseDeltaBlocks,
	parseDeltaColor,
	type QuillDelta,
	runStyle,
} from '../shared/delta.ts';
import { bundledFontFamily } from '../shared/font-assets.ts';
import { fontFace } from '../shared/font-face.ts';
import { headingStyle as resolveHeadingStyle } from '../shared/headings.ts';
import { fitImageSize } from '../shared/image-size.ts';
import { LayoutFitError } from '../shared/layout-diagnostics.ts';
import { pointSettings, points } from '../shared/length.ts';
import { type Resolved, richTextSettings } from '../shared/node-settings.ts';
import {
	loadHyphenation,
	loadParagraphLayout,
	wrapHyphenatedText,
} from '../shared/paragraph-layout.ts';
import {
	type ListItem,
	listBlocks,
	paragraphBlock,
	type RichText,
} from '../shared/rich-text.ts';
import type {
	DeltaSettings,
	FontFaceOptions,
	ListSettings,
	ParagraphSettings,
} from '../shared/types.ts';
import { convertColor, parseLink } from '../shared/util.ts';
import { Node } from './Node.ts';
import type { Renderer } from './Renderer.ts';

export type {
	DeltaAttributes,
	DeltaImageInsert,
	DeltaOperation,
	QuillDelta,
} from '../shared/delta.ts';

type ListType = 'ordered' | 'bullet' | null;
type ResolvedColor = [number, number, number, number?];

interface ListGroup {
	type: Exclude<ListType, null>;
	count: number;
	markerWidth: number;
}

interface DeltaTextStyle {
	font: string;
	fontStyle: 'normal' | 'bold' | 'italic' | 'bolditalic';
	fontSize: number;
	color: ResolvedColor;
	underline: boolean;
	strike: boolean;
	link: string | null;
}

interface DeltaToken {
	text: string;
	style: DeltaTextStyle;
	whitespace: boolean;
}

interface DeltaTextRun {
	spans: DeltaFontSpan[];
	width: number;
	style: DeltaTextStyle;
}

interface DeltaFontSpan {
	text: string;
	font: string;
	fontStyle: string;
	width: number;
}

interface DeltaTextListMarker {
	type: 'text';
	text: string;
	xOffset: number;
	width: number;
	style: DeltaTextStyle;
}

interface DeltaBulletListMarker {
	type: 'bullet';
	xOffset: number;
	width: number;
	radius: number;
	color: ResolvedColor;
}

type DeltaListMarker = DeltaTextListMarker | DeltaBulletListMarker;

interface DeltaLineUnit {
	type: 'line';
	runs: DeltaTextRun[];
	height: number;
	textOffset: number;
	heading: boolean;
	blank: boolean;
	marginTop: number;
	marginBottom: number;
	marker?: DeltaListMarker;
}

interface DeltaImageUnit {
	type: 'image';
	source: string;
	format: string;
	width: number;
	imageHeight: number;
	marginLeft: number;
	marginTop: number;
	marginBottom: number;
	link: string | null;
	height: number;
}

type DeltaRenderUnit = DeltaLineUnit | DeltaImageUnit;

let graphemeSegmenter: Intl.Segmenter | undefined;

function graphemes(text: string) {
	graphemeSegmenter ??= new Intl.Segmenter(undefined, {
		granularity: 'grapheme',
	});
	return graphemeSegmenter.segment(text);
}

type PdfFont = ReturnType<Renderer['doc']['getFont']>;
const standardFontNames = new Set<string>(Object.values(FontNames));

function canEncode(font: PdfFont, text: string): boolean {
	// jsPDF's TTF encoder operates on UTF-16 code units, and does not
	// apply variation selectors or shape emoji sequences.
	if (
		/[\p{Surrogate}\p{Default_Ignorable_Code_Point}\u{10000}-\u{10FFFF}]/u.test(
			text,
		)
	)
		return false;
	const metadata = font.metadata;
	if (
		font.encoding === 'Identity-H' &&
		typeof metadata.characterToGlyph === 'function'
	) {
		return [...text].every(
			(char) => metadata.characterToGlyph(char.charCodeAt(0)) !== 0,
		);
	}
	if (font.encoding === 'WinAnsiEncoding') {
		const encoding = metadata.Unicode?.encoding?.WinAnsiEncoding;
		return [...text].every((char) => {
			const code = char.charCodeAt(0);
			return (
				(code >= 32 && code <= 126) ||
				(code >= 160 && code <= 255) ||
				Boolean(encoding?.[code])
			);
		});
	}
	// An unknown encoding is not a coverage guarantee. Keep plain ASCII.
	return /^[\x20-\x7E]+$/.test(text);
}

class RichTextFlow extends Node {
	declare settings: Resolved<ReturnType<typeof richTextSettings>>;
	private readonly blocks: ReturnType<typeof parseDeltaBlocks>;
	#units: DeltaRenderUnit[] = [];
	#contentHeight = 0;
	#preparedWidth?: number;
	#usesAvailableWidth: boolean;
	#hyphenate?: Awaited<ReturnType<typeof loadHyphenation>>;
	#fallbackOverride?: string;
	#fallbackFont?: string;
	#fontColor: ResolvedColor;
	#linkColor: ResolvedColor;
	#textLayoutCache = new Map<string, Omit<DeltaTextRun, 'style'>>();

	constructor(
		renderer: Renderer,
		blocks: ReturnType<typeof parseDeltaBlocks>,
		settings: DeltaSettings = {},
	) {
		super(renderer, richTextSettings(settings, renderer.fontSize));
		this.#usesAvailableWidth =
			settings.width === undefined && settings.textAlign === 'justify';
		this.blocks = blocks;
		this.#fallbackOverride = settings.fallbackFont;
		this.#fontColor = convertColor(this.settings.color);
		this.#linkColor = convertColor(this.settings.linkStyle.color);
	}

	get splittable(): boolean {
		return true;
	}

	get width(): number {
		return this.#usesAvailableWidth
			? Math.min(
					this.maxWidth,
					this.parent?.innerWidth ?? this.renderer.contentWidth,
				)
			: super.width;
	}

	get height(): number {
		return Math.max(this.#contentHeight + this.totalInsetY, this.minHeight);
	}

	get flowMarginTop(): number {
		let spacing = 0;
		for (const unit of this.#units) {
			if (unit.type !== 'line') break;
			if (!unit.blank) return spacing + unit.marginTop;
			spacing += unit.height;
		}
		return spacing;
	}

	get flowMarginBottom(): number {
		const last = this.#units.at(-1);
		return (
			super.flowMarginBottom + (last?.type === 'line' ? last.marginBottom : 0)
		);
	}

	protected heightForRender(): number {
		return this.flowHeight;
	}

	async prepareForRender(cellOverflow?: string): Promise<void> {
		if (this.#preparedWidth === this.width) return;

		if (
			!this.settings.fontFamily ||
			this.settings.fontFamily === bundledFontFamily
		) {
			await this.renderer.prepareDefaultFont?.();
			const family = this.settings.fontFamily ?? this.renderer.defaultFont;
			if (family) this.renderer.doc.setFont(family, 'normal');
		}

		const blocks = this.blocks;
		const units: DeltaRenderUnit[] = [];
		this.#hyphenate = cellOverflow
			? undefined
			: await loadHyphenation(this.renderer.language);
		const paragraphLayout =
			this.settings.textAlign === 'justify' && !cellOverflow
				? await loadParagraphLayout(this.renderer.language)
				: undefined;
		const listGroups = new Map<number, ListGroup>();
		let depth = -1;
		const listItems = blocks.map((block) => {
			const type = block.type === 'line' && this.#getListType(block.attributes);
			if (!type) {
				listGroups.clear();
				depth = -1;
				return undefined;
			}
			const { indent } = block.attributes;
			depth =
				indent !== undefined && Number.isSafeInteger(indent)
					? Math.min(Math.max(0, indent), depth + 1)
					: 0;
			for (const level of listGroups.keys())
				if (level > depth) listGroups.delete(level);
			let group = listGroups.get(depth);
			if (group?.type !== type) {
				group = { type, count: 0, markerWidth: 0 };
				listGroups.set(depth, group);
			}
			const number = ++group.count;
			const style = this.#styleFromAttributes(
				block.attributes,
				true,
				this.settings.fontSize,
			);
			const marker = this.#createListMarker(type, `${number}.`, style);
			group.markerWidth = Math.max(group.markerWidth, marker.width);
			return { marker, group, number, depth };
		});
		const images = await Promise.all(
			blocks.map((block) =>
				block.type === 'image' ? this.#createImageUnit(block) : null,
			),
		);

		const listOffsets: { trackStart: number; textOffset: number }[] = [];
		const markerGap = 4;
		for (const [index, block] of blocks.entries()) {
			if (block.type === 'image') {
				const imageUnit = images[index];
				if (imageUnit) units.push(imageUnit);
				continue;
			}

			const level =
				!this.#getListType(block.attributes) &&
				deltaHeadingLevel(
					block.attributes.header,
					this.settings.headingStartLevel,
				);
			const headingStyle = level
				? resolveHeadingStyle(level, this.settings.fontSize, {
						...this.renderer.headings?.[level],
						...this.settings.headings?.[level],
					})
				: undefined;
			this.#fallbackFont = this.#fallbackOverride;
			if (!this.#fallbackFont) {
				const styles = this.#fallbackStyles(block, headingStyle);
				if (styles)
					this.#fallbackFont = await this.renderer.prepareDeltaFallback(styles);
			}
			const item = listItems[index];
			let placement:
				| { marker: DeltaListMarker; textOffset: number; gap: number }
				| undefined;
			if (item) {
				const { marker, group, number, depth } = item;
				const key = group.type === 'ordered' ? 'orderedList' : 'unorderedList';
				const list = (this.settings as ListSettings)[key];
				const defaults = this.renderer[key];
				const indent = list?.marginLeft ?? defaults?.marginLeft;
				const parent = listOffsets[depth - 1];
				// Explicit insets start at the parent's text; an unset nested
				// inset preserves the existing 18-unit marker-to-marker step.
				const trackStart =
					indent === undefined
						? parent
							? parent.trackStart + 18
							: 0
						: (parent?.textOffset ?? 0) + points(indent);
				const trackEnd = trackStart + group.markerWidth;
				marker.xOffset = trackEnd - marker.width;
				const textOffset = trackEnd + markerGap;
				listOffsets[depth] = { trackStart, textOffset };
				placement = {
					marker,
					textOffset,
					gap: number > 1 ? points(list?.gap ?? defaults?.gap ?? 0) : 0,
				};
			}
			const lineUnits = this.#createLineUnits(block, {
				headingStyle,
				item: placement,
				paragraphLayout,
				cellOverflow,
			});
			units.push(...lineUnits);
		}

		this.#textLayoutCache.clear();
		this.#setPreparedUnits(units);
	}

	#fallbackStyles(block: ParsedLineBlock, headingStyle?: FontFaceOptions) {
		const { doc } = this.renderer;
		const previous = doc.getFont();
		const segments = block.segments.map(({ text, attributes }) => ({
			text: text.replace(/\r/g, ''),
			style: this.#styleFromAttributes(
				attributes,
				false,
				this.settings.fontSize,
				headingStyle,
			),
		}));
		const needsFallback = segments.some(
			({ text, style }) =>
				text.length > 0 &&
				!canEncode(doc.setFont(style.font, style.fontStyle).getFont(), text),
		);
		doc.setFont(previous.fontName, previous.fontStyle);
		if (needsFallback) {
			// A grapheme can start in one styled segment and end in another.
			return new Set(segments.map(({ style }) => style.fontStyle));
		}
	}

	protected cellLines(content: RichText, width: number, cellOverflow: string) {
		const block = paragraphBlock(content);
		// The grid prepares all bundled faces once, before laying out any cells.
		this.#fallbackFont = this.#fallbackStyles(block)
			? bundledFontFamily
			: undefined;
		const lines = this.#createLineUnits(block, { cellOverflow, width });
		this.#textLayoutCache.clear();
		return lines;
	}

	split(startingY: number, extraMargin = 0, atPageStart = false): Node[] {
		if (this.#preparedWidth === undefined) return [this];

		const ownExtraMargin = this.totalInsetY;
		const pageHeight = this.renderer.doc.internal.pageSize.height;
		const newPageStartY =
			this.renderer.totalPageMargins + this.totalInsetY + extraMargin;
		let currentY = startingY + ownExtraMargin;
		let pageStart = atPageStart;

		const chunks: DeltaRenderUnit[][] = [];
		let currentChunk: DeltaRenderUnit[] = [];
		let checkedThrough = -1;
		for (let index = 0; index < this.#units.length; index++) {
			const unit = this.#units[index];
			const blank = unit.type === 'line' && unit.blank;
			if (pageStart && blank) continue;
			let end = index;
			let height = unit.height;
			if (index > checkedThrough && unit.type === 'line' && unit.heading) {
				let groupHeight = height;
				// Keep all heading lines and intervening blanks with the first content line or image.
				for (let next = index + 1; next < this.#units.length; next++) {
					const following = this.#units[next];
					checkedThrough = next;
					groupHeight += following.height;
					if (
						following.type === 'line' &&
						(following.heading || (!following.runs.length && !following.marker))
					)
						continue;
					if (
						newPageStartY +
							groupHeight -
							unit.marginTop -
							(following.type === 'line' ? following.marginBottom : 0) <=
						pageHeight
					) {
						end = next;
						height = groupHeight;
					}
					break;
				}
			}
			const last = this.#units[end];
			const top = unit.type === 'line' ? unit.marginTop : 0;
			const bottom = last.type === 'line' ? last.marginBottom : 0;
			if (
				(currentChunk.length > 0 || end > index || blank) &&
				currentY + height - bottom - (pageStart ? top : 0) > pageHeight
			) {
				if (currentChunk.length > 0) {
					chunks.push(currentChunk);
					currentChunk = [];
				}
				currentY = newPageStartY;
				pageStart = true;
				if (blank) continue;
			}
			for (let i = index; i <= end; i++) currentChunk.push(this.#units[i]);
			index = end;
			currentY += height - (pageStart ? top : 0);
			pageStart = false;
		}
		if (currentChunk.length > 0) chunks.push(currentChunk);

		if (chunks.length <= 1) return [this];

		return chunks.map((units, index) => {
			const isLastChunk = index === chunks.length - 1;
			const last = units.at(-1);
			if (!isLastChunk && last?.type === 'line' && last.marginBottom) {
				units[units.length - 1] = {
					...last,
					height: last.height - last.marginBottom,
					marginBottom: 0,
				};
			}
			const splitNodeSettings: DeltaSettings = {
				...this.settings,
				fallbackFont: this.#fallbackOverride,
				width: this.width,
				marginBottom: isLastChunk ? this.settings.marginBottom : 0,
				marginTop: index === 0 ? this.settings.marginTop : 0,
			};
			const splitNode = new RichTextFlow(
				this.renderer,
				this.blocks,
				splitNodeSettings,
			);
			splitNode.endsPage = !isLastChunk;
			if (this.parent) splitNode.setParent(this.parent);
			splitNode.#setPreparedUnits(units);
			return splitNode;
		});
	}

	async render(
		x: number,
		y: number,
		lastElementOfDocument = false,
		atPageStart = false,
	): Promise<void> {
		await this.prepareForRender();
		await super.render(
			x,
			y + (atPageStart ? 0 : this.flowMarginTop),
			lastElementOfDocument,
			atPageStart,
		);

		const contentX = x + this.insets.left;
		let currentY = y + this.insets.top;
		let pageStart = atPageStart;
		for (const unit of this.#units) {
			if (unit.type === 'line') {
				if (pageStart && unit.blank) continue;
				const top = pageStart ? 0 : unit.marginTop;
				this.renderLineUnit(unit, contentX, currentY + top);
				currentY += unit.height - unit.marginTop + top;
				pageStart = false;
				continue;
			}

			pageStart = false;
			const imageX = contentX + unit.marginLeft;
			const imageY = currentY + unit.marginTop;
			await this.renderer.renderImage(
				unit.source,
				unit.format,
				imageX,
				imageY,
				unit.width,
				unit.imageHeight,
			);
			if (unit.link) {
				this.renderer.doc.link(imageX, imageY, unit.width, unit.imageHeight, {
					url: unit.link,
				});
			}
			currentY += unit.height;
		}
	}

	#setPreparedUnits(units: DeltaRenderUnit[]): void {
		this.#units = units;
		this.#contentHeight = this.#units.reduce(
			(sum, unit) => sum + unit.height,
			0,
		);
		this.#preparedWidth = this.width;
	}

	#createLineUnits(
		block: ParsedLineBlock,
		{
			headingStyle,
			item,
			paragraphLayout,
			cellOverflow,
			width = this.innerWidth,
		}: {
			headingStyle?: ReturnType<typeof resolveHeadingStyle>;
			item?: { marker: DeltaListMarker; textOffset: number; gap: number };
			paragraphLayout?: Awaited<ReturnType<typeof loadParagraphLayout>>;
			cellOverflow?: string;
			width?: number;
		},
	): DeltaLineUnit[] {
		const textOffset = item?.textOffset ?? 0;
		const availableTextWidth = Math.max(
			width - textOffset,
			cellOverflow ? 0 : 1,
		);
		const baseFontSize = headingStyle?.fontSize ?? this.settings.fontSize;
		const tokens = this.#segmentsToTokens(
			autoLinkSegments(
				block.segments,
				this.settings.autoLinkBehavior ?? this.renderer.autoLinkBehavior,
			),
			baseFontSize,
			headingStyle,
			!!cellOverflow,
		);
		const heading = headingStyle !== undefined;
		const justify = this.settings.textAlign === 'justify' && !item && !heading;
		let lastWordToken = justify ? tokens.length - 1 : -1;
		while (lastWordToken >= 0 && tokens[lastWordToken].whitespace)
			lastWordToken--;

		const units: DeltaLineUnit[] = [];
		let lineRuns: DeltaTextRun[] = [];
		let lineWidth = 0;
		let gaps: DeltaTextRun[] = [];
		let pendingGap: DeltaTextRun | undefined;
		let trailingWidth = 0;
		let lastWordEnd = 0;

		const pushLine = (wrapped = false): void => {
			if (wrapped && gaps.length > 0) {
				const extra =
					(availableTextWidth - (lineWidth - trailingWidth)) / gaps.length;
				if (extra > 0) {
					lineRuns.length = lastWordEnd;
					for (const gap of gaps) {
						gap.width += extra;
						gap.spans[gap.spans.length - 1].width += extra;
					}
				}
			}
			if (justify) {
				const runs: DeltaTextRun[] = [];
				for (const run of lineRuns) {
					const previous = runs.at(-1);
					if (previous && this.#stylesEqual(previous.style, run.style)) {
						previous.spans.push(...run.spans);
						previous.width += run.width;
					} else {
						runs.push(run);
					}
				}
				lineRuns = runs;
			}
			const lineHeight = this.#lineHeightForFontSize(baseFontSize);
			const marginTop =
				units.length === 0 ? (headingStyle?.marginTop ?? item?.gap ?? 0) : 0;
			units.push({
				type: 'line',
				runs: lineRuns,
				height: marginTop + lineHeight,
				textOffset,
				heading,
				blank: block.segments.length === 0 && !item,
				marginTop,
				marginBottom: 0,
				marker: units.length === 0 ? item?.marker : undefined,
			});
			lineRuns = [];
			lineWidth = 0;
			gaps = [];
			pendingGap = undefined;
			trailingWidth = 0;
			lastWordEnd = 0;
		};

		const addRun = (
			text: string,
			style: DeltaTextStyle,
			whitespace = false,
			wordSpacing?: number,
		): void => {
			if (text.length === 0) return;
			const { width, spans } = this.#layoutText(text, style);
			if (width <= 0) return;
			if (wordSpacing !== undefined) {
				// Preserve the solver's advances through rendering and link geometry.
				const positioned = spans.map((span) => ({ ...span }));
				positioned[positioned.length - 1].width += wordSpacing;
				lineRuns.push({ spans: positioned, width: width + wordSpacing, style });
				return;
			}
			const lastRun = lineRuns[lineRuns.length - 1];
			if (
				lastRun &&
				!(justify && (whitespace || trailingWidth > 0)) &&
				this.#stylesEqual(lastRun.style, style)
			) {
				for (const span of spans) {
					const lastSpan = lastRun.spans.at(-1);
					if (
						lastSpan?.font === span.font &&
						lastSpan?.fontStyle === span.fontStyle
					) {
						lastSpan.text += span.text;
						lastSpan.width += span.width;
					} else {
						lastRun.spans.push({ ...span });
					}
				}
				lastRun.width += width;
			} else {
				lineRuns.push({
					spans: spans.map((span) => ({ ...span })),
					width,
					style,
				});
			}
			if (justify) {
				if (whitespace) {
					if (!/^ +$/.test(text)) pendingGap = undefined;
					else if (trailingWidth === 0) pendingGap = lineRuns.at(-1);
					trailingWidth += width;
				} else {
					if (pendingGap) gaps.push(pendingGap);
					pendingGap = undefined;
					trailingWidth = 0;
					lastWordEnd = lineRuns.length;
				}
			}
			lineWidth += width;
		};

		const source = tokens.map(({ text }) => text).join('');
		let wrapped:
			| {
					start: number;
					end: number;
					hyphenated: boolean;
					wordSpacing?: number;
			  }[]
			| undefined;
		if (justify && paragraphLayout && tokens.length) {
			// Preserve Delta whitespace when the solver's single-space model differs.
			const result = /[^\S ]| {2}|^ | $/u.test(source)
				? undefined
				: paragraphLayout.layout<DeltaTextStyle>(
						tokens,
						availableTextWidth,
						(text, style) => this.#measureText(text, style ?? tokens[0].style),
					);
			const starts = result?.paragraph.starts;
			if (result && starts) {
				wrapped = result.lines.map((line) => {
					const lastWord = line.end - 1;
					return {
						start: starts[line.start] + (line.startOffset ?? 0),
						end:
							starts[lastWord] +
							(line.endOffset ?? result.paragraph.words[lastWord].length),
						hyphenated: !!line.isHyphenated,
						wordSpacing: line.wordSpacing,
					};
				});
			}
		}
		if (!wrapped && this.#hyphenate) {
			let tokenIndex = 0;
			let tokenStart = 0;
			// The legacy Delta wrapper drops indentation at the start of a line.
			const leading = source.length - source.trimStart().length;
			wrapped = wrapHyphenatedText(
				source.slice(leading),
				availableTextWidth,
				(start, end, hyphenated) => {
					start += leading;
					end += leading;
					// Line starts only advance; measure each slice in its original styles.
					while (
						tokenIndex < tokens.length &&
						tokenStart + tokens[tokenIndex].text.length <= start
					) {
						tokenStart += tokens[tokenIndex++].text.length;
					}
					let width = 0;
					let offset = tokenStart;
					for (let i = tokenIndex; offset < end; i++) {
						const token = tokens[i];
						const limit = offset + token.text.length;
						width += this.#measureText(
							source.slice(Math.max(start, offset), Math.min(end, limit)) +
								(hyphenated && limit >= end ? '-' : ''),
							token.style,
						);
						offset = limit;
					}
					return width;
				},
				this.#hyphenate,
			).map((line) => ({
				...line,
				start: line.start + leading,
				end: line.end + leading,
			}));
		}
		if (wrapped) {
			let tokenIndex = 0;
			let tokenStart = 0;
			for (const [index, line] of wrapped.entries()) {
				const { start, end, hyphenated, wordSpacing } = line;
				while (tokenStart < end) {
					const token = tokens[tokenIndex];
					const tokenEnd = tokenStart + token.text.length;
					if (tokenEnd > start) {
						const piece = source.slice(
							Math.max(start, tokenStart),
							Math.min(end, tokenEnd),
						);
						addRun(
							hyphenated && tokenEnd >= end ? `${piece}-` : piece,
							token.style,
							token.whitespace,
							wordSpacing === undefined
								? undefined
								: token.whitespace
									? wordSpacing
									: 0,
						);
					}
					if (tokenEnd > end) break;
					tokenStart = tokenEnd;
					tokenIndex++;
				}
				pushLine(wordSpacing === undefined && index < wrapped.length - 1);
			}
			if (headingStyle) {
				const last = units[units.length - 1];
				last.marginBottom = headingStyle.marginBottom;
				last.height += last.marginBottom;
			}
			return units;
		}

		for (let index = 0; index < tokens.length; index++) {
			const token = tokens[index];
			if (cellOverflow && !token.whitespace) {
				// Formatting and link boundaries are not word breaks in a cell.
				let end = index;
				let width = 0;
				while (end < tokens.length && !tokens[end].whitespace) {
					const part = tokens[end++];
					width += this.#measureText(part.text, part.style);
				}
				const limit = availableTextWidth + 0.01;
				if (width > limit)
					throw new LayoutFitError(cellOverflow, 'horizontal-overflow');
				if (lineRuns.length && lineWidth + width > limit) pushLine(true);
				for (; index < end; index++) {
					const part = tokens[index];
					addRun(part.text, part.style);
				}
				index--;
				continue;
			}
			let remainder = token.text;
			while (remainder.length > 0) {
				if (token.whitespace && lineRuns.length === 0) {
					break;
				}

				const remainingWidth = availableTextWidth - lineWidth;
				if (remainingWidth <= 0 && lineRuns.length > 0) {
					pushLine(index <= lastWordToken);
					continue;
				}

				const tokenWidth = this.#measureText(remainder, token.style);
				if (tokenWidth <= remainingWidth) {
					addRun(remainder, token.style, token.whitespace);
					break;
				}

				if (token.whitespace) {
					pushLine(index < lastWordToken);
					break;
				}

				if (lineRuns.length > 0 && tokenWidth <= availableTextWidth) {
					pushLine(true);
					continue;
				}

				const [head, tail] = this.#splitTextToFit(
					remainder,
					token.style,
					Math.max(remainingWidth, 0),
					false,
				);
				if (head.length === 0) {
					if (lineRuns.length > 0) {
						pushLine(true);
						continue;
					}
					const [forcedHead, forcedTail] = this.#splitTextToFit(
						remainder,
						token.style,
						availableTextWidth,
						true,
					);
					addRun(forcedHead, token.style);
					remainder = forcedTail;
					if (remainder.length > 0) {
						pushLine();
					}
					continue;
				}

				addRun(head, token.style);
				remainder = tail;
				if (remainder.length > 0) {
					pushLine();
				}
			}
		}

		if (lineRuns.length > 0) {
			pushLine();
		}

		if (units.length === 0) {
			pushLine();
		}
		if (headingStyle) {
			const last = units[units.length - 1];
			last.marginBottom = headingStyle.marginBottom;
			last.height += last.marginBottom;
		}

		return units;
	}

	#segmentsToTokens(
		segments: ReturnType<typeof autoLinkSegments>,
		baseFontSize: number,
		heading: FontFaceOptions | undefined,
		cell: boolean,
	): DeltaToken[] {
		const tokens: DeltaToken[] = [];
		const text = segments
			.map((segment) => segment.text.replace(/\r/g, ''))
			.join('');
		const clusters =
			this.#fallbackFont && /[\u0080-\uFFFF]/.test(text)
				? graphemes(text)
				: undefined;
		let start = 0;
		let end = 0;
		for (const segment of segments) {
			end += segment.text.replace(/\r/g, '').length;
			if (start >= end) continue;
			// A Delta formatting boundary can land inside a grapheme. Give
			// the entire grapheme the style of its first code unit.
			const last = clusters?.containing(end - 1);
			const boundary = last ? last.index + last.segment.length : end;
			const part = text.slice(start, boundary);
			start = boundary;
			const style = this.#styleFromAttributes(
				segment.attributes,
				false,
				baseFontSize,
				heading,
				segment.autoLink === 'linkUnstyled',
			);
			const pieces = clusters
				? Array.from(graphemes(part), (item) => item.segment)
				: ((cell
						? part.match(/[^\S\u00a0\u2007\u202f]+|[\S\u00a0\u2007\u202f]+/g)
						: part.match(/\s+|\S+/g)) ?? []);
			let token: DeltaToken | undefined;
			for (const piece of pieces) {
				const whitespace = (cell ? /^[^\S\u00a0\u2007\u202f]+$/ : /^\s+$/).test(
					piece,
				);
				if (token?.whitespace === whitespace) {
					token.text += piece;
				} else {
					token = { text: piece, style, whitespace };
					tokens.push(token);
				}
			}
		}
		return tokens;
	}

	#splitTextToFit(
		text: string,
		style: DeltaTextStyle,
		maxWidth: number,
		forceAtLeastOneCharacter: boolean,
	): [string, string] {
		if (text.length === 0) return ['', ''];
		const ends =
			this.#fallbackFont && /[\u0080-\uFFFF]/.test(text)
				? Array.from(
						graphemes(text),
						(item) => item.index + item.segment.length,
					)
				: undefined;
		const offset = (index: number) => (ends ? ends[index - 1] : index);
		if (maxWidth <= 0) {
			if (!forceAtLeastOneCharacter) return ['', text];
			return [text.slice(0, offset(1)), text.slice(offset(1))];
		}

		let low = 1;
		let high = ends?.length ?? text.length;
		let fitLength = 0;
		while (low <= high) {
			const middle = Math.floor((low + high) / 2);
			const candidate = text.slice(0, offset(middle));
			const width = this.#measureText(candidate, style);
			if (width <= maxWidth) {
				fitLength = middle;
				low = middle + 1;
			} else {
				high = middle - 1;
			}
		}

		if (fitLength === 0) {
			if (!forceAtLeastOneCharacter) return ['', text];
			fitLength = 1;
		}
		return [text.slice(0, offset(fitLength)), text.slice(offset(fitLength))];
	}

	#createListMarker(
		listType: Exclude<ListType, null>,
		markerText: string,
		style: DeltaTextStyle,
	): DeltaListMarker {
		if (listType === 'ordered') {
			return {
				type: 'text',
				text: markerText,
				xOffset: 0,
				width: this.#measureText(markerText, style),
				style,
			};
		}
		const radius = Math.max(style.fontSize * 0.16, 1.5);
		return {
			type: 'bullet',
			xOffset: 0,
			width: radius * 2,
			radius,
			color: style.color,
		};
	}

	#styleFromAttributes(
		attributes: DeltaAttributes,
		forceNonInteractive = false,
		baseFontSize = this.settings.fontSize,
		heading?: FontFaceOptions,
		unstyledLink = false,
	): DeltaTextStyle {
		const link = forceNonInteractive ? null : parseLink(attributes.link);
		const styledLink = link !== null && !unstyledLink;
		const style = runStyle(
			attributes,
			heading,
			styledLink ? this.settings.linkStyle.textDecorationLine : undefined,
		);
		const color =
			parseDeltaColor(attributes.color) ??
			(styledLink ? this.#linkColor : this.#fontColor);

		return {
			font: this.renderer.fontFamily(this.settings.fontFamily, style),
			fontStyle: fontFace(style),
			fontSize: baseFontSize,
			color,
			underline: !forceNonInteractive && style.underline,
			strike: !forceNonInteractive && style.strike,
			link,
		};
	}

	#measureText(text: string, style: DeltaTextStyle): number {
		return this.#layoutText(text, style).width;
	}

	#layoutText(
		text: string,
		style: DeltaTextStyle,
	): Omit<DeltaTextRun, 'style'> {
		const key = `${this.#fallbackFont ?? ''}|${style.font ?? ''}|${style.fontStyle}|${style.fontSize}|${text}`;
		const cached = this.#textLayoutCache.get(key);
		if (cached !== undefined) return cached;

		const doc = this.renderer.doc;
		this.#applyFont(style);
		const primary = doc.getFont();
		const spans: DeltaFontSpan[] = [];
		if (!this.#fallbackFont || canEncode(primary, text)) {
			spans.push({
				text,
				font: style.font,
				fontStyle: style.fontStyle,
				width: this.#measureSpan(text, primary),
			});
		} else {
			const styles = doc.getFontList()[this.#fallbackFont] ?? [];
			const fallbackStyle = styles.includes(style.fontStyle)
				? style.fontStyle
				: 'normal';
			const fallback = styles.includes(fallbackStyle)
				? doc.setFont(this.#fallbackFont, fallbackStyle).getFont()
				: undefined;
			const replacement = '\uFFFD';
			const replacementFont = canEncode(primary, replacement)
				? primary
				: fallback && canEncode(fallback, replacement)
					? fallback
					: undefined;
			for (const { segment } of graphemes(text)) {
				const font = canEncode(primary, segment)
					? primary
					: fallback && canEncode(fallback, segment)
						? fallback
						: undefined;
				const { fontName, fontStyle } = font ?? replacementFont ?? primary;
				const printable = font ? segment : replacementFont ? replacement : '?';
				const last = spans.at(-1);
				if (last?.font === fontName && last.fontStyle === fontStyle) {
					last.text += printable;
				} else {
					spans.push({ text: printable, font: fontName, fontStyle, width: 0 });
				}
			}
			for (const span of spans) {
				doc.setFont(span.font, span.fontStyle);
				span.width = this.#measureSpan(span.text, doc.getFont());
			}
			doc.setFont(primary.fontName, primary.fontStyle);
		}
		const layout = {
			spans,
			width: spans.reduce((sum, span) => sum + span.width, 0),
		};
		this.#textLayoutCache.set(key, layout);
		return layout;
	}

	#measureSpan(text: string, font: PdfFont): number {
		const doc = this.renderer.doc;
		if (
			font.encoding === 'WinAnsiEncoding' &&
			standardFontNames.has(font.postScriptName)
		) {
			// WinAnsi text is emitted with Tj, without kerning adjustments.
			// jsPDF's approximate, kerned widths can make the next span overlap.
			const metrics = Font.load(font.postScriptName as FontNames);
			let units = 0;
			for (const char of text) {
				const code = char.charCodeAt(0);
				if (!Encodings.WinAnsi.canEncodeUnicodeCodePoint(code))
					return doc.getTextWidth(text);
				const glyph = Encodings.WinAnsi.encodeUnicodeCodePoint(code);
				const width = metrics.getWidthOfGlyph(glyph.name);
				if (typeof width !== 'number') return doc.getTextWidth(text);
				units += width;
			}
			return (units * doc.getFontSize()) / 1000;
		}
		return doc.getTextWidth(text);
	}

	#applyFont(style: DeltaTextStyle): void {
		this.renderer.doc.setFontSize(style.fontSize);
		this.renderer.doc.setFont(style.font, style.fontStyle);
	}

	#setTextColor(color: ResolvedColor): void {
		this.renderer.doc.setTextColor(color[0], color[1], color[2]);
	}

	#lineHeightForFontSize(fontSize: number): number {
		return fontSize * this.settings.lineHeight;
	}

	#stylesEqual(a: DeltaTextStyle, b: DeltaTextStyle): boolean {
		return (
			a.font === b.font &&
			a.fontStyle === b.fontStyle &&
			a.fontSize === b.fontSize &&
			a.underline === b.underline &&
			a.strike === b.strike &&
			a.link === b.link &&
			a.color[0] === b.color[0] &&
			a.color[1] === b.color[1] &&
			a.color[2] === b.color[2]
		);
	}

	protected renderLineUnit(unit: DeltaLineUnit, x: number, y: number): void {
		const textOptions = {
			baseline: 'top' as const,
		};

		if (unit.marker) {
			if (unit.marker.type === 'text') {
				this.#applyFont(unit.marker.style);
				this.#setTextColor(unit.marker.style.color);
				this.renderer.doc.text(
					unit.marker.text,
					x + unit.marker.xOffset,
					y,
					textOptions,
				);
			} else {
				const fontSize = unit.runs[0]?.style.fontSize ?? this.settings.fontSize;
				// jsPDF's top baseline is (2 - lineHeightFactor) em below y.
				const center =
					fontSize * (1.7 - this.renderer.doc.getLineHeightFactor());
				this.renderer.doc.setFillColor(
					unit.marker.color[0],
					unit.marker.color[1],
					unit.marker.color[2],
				);
				this.renderer.doc.circle(
					x + unit.marker.xOffset + unit.marker.width / 2,
					y + center,
					unit.marker.radius,
					'F',
				);
			}
		}

		let currentX = x + unit.textOffset;
		for (const run of unit.runs) {
			this.#applyFont(run.style);
			this.#setTextColor(run.style.color);
			let spanX = currentX;
			let underline: { offset: number; thickness: number } | undefined;
			const gaps: [start: number, end: number][] = [];
			for (const span of run.spans) {
				this.renderer.doc.setFont(span.font, span.fontStyle);
				if (run.style.underline) {
					const font = this.renderer.doc.getFont();
					// Keep the same underline position and thickness across mixed fonts.
					if (span === run.spans[0]) {
						const standard = standardFontNames.has(font.postScriptName)
							? Font.load(font.postScriptName as FontNames)
							: undefined;
						const units = standard ? 1000 : font.metadata.head?.unitsPerEm;
						const position =
							standard?.UnderlinePosition ??
							font.metadata.post?.underlinePosition;
						const thickness =
							standard?.UnderlineThickness ??
							font.metadata.post?.underlineThickness;
						if (
							Number.isFinite(units) &&
							units > 0 &&
							Number.isFinite(position) &&
							Number.isFinite(thickness) &&
							thickness > 0
						) {
							underline = {
								// Standard-font AFM gives the center; OpenType gives the top edge.
								offset: (-position - (standard ? thickness / 2 : 0)) / units,
								thickness: thickness / units,
							};
						}
					}
					// Skip the whole advance of common Latin descenders, not their outlines.
					for (const { index, segment } of graphemes(span.text)) {
						if (!/^[gjpqy]/.test(segment.normalize('NFD'))) continue;
						gaps.push([
							spanX + this.#measureSpan(span.text.slice(0, index), font),
							spanX +
								this.#measureSpan(
									span.text.slice(0, index + segment.length),
									font,
								),
						]);
					}
				}
				this.renderer.doc.text(span.text, spanX, y, textOptions);
				spanX += span.width;
			}
			if (run.spans.at(-1)?.font !== run.style.font) this.#applyFont(run.style);

			if (run.style.link) {
				this.renderer.doc.link(
					currentX,
					y,
					run.width,
					unit.height - unit.marginTop - unit.marginBottom,
					{
						url: run.style.link,
					},
				);
			}
			if (run.style.underline) {
				const doc = this.renderer.doc;
				const fontHeight = doc.getFontSize();
				const baselineY = y + fontHeight * (2 - doc.getLineHeightFactor());
				const thickness =
					this.settings.textDecorationThickness ??
					fontHeight * (underline?.thickness ?? 0.05);
				const underlineY =
					baselineY + fontHeight * (underline?.offset ?? 0.1) + thickness / 2;
				doc.setDrawColor(
					run.style.color[0],
					run.style.color[1],
					run.style.color[2],
				);
				doc.setLineWidth(thickness);
				let start = currentX;
				for (const [gapStart, gapEnd] of gaps) {
					if (start < gapStart)
						doc.line(start, underlineY, gapStart, underlineY);
					start = gapEnd;
				}
				if (start < spanX) doc.line(start, underlineY, spanX, underlineY);
			}
			if (run.style.strike) {
				const doc = this.renderer.doc;
				const em = doc.getFontSize();
				const strikeY = y + em * (2 - doc.getLineHeightFactor() - 0.3);
				doc.setDrawColor(
					run.style.color[0],
					run.style.color[1],
					run.style.color[2],
				);
				doc.setLineWidth(this.settings.textDecorationThickness ?? em * 0.05);
				doc.line(currentX, strikeY, spanX, strikeY);
			}

			currentX += run.width;
		}
	}

	async #createImageUnit(
		block: ParsedImageBlock,
	): Promise<DeltaImageUnit | null> {
		if (!block.source) return null;

		const dimensions = await this.renderer.getImageDimensions(block.source);
		if (dimensions.width <= 0 || dimensions.height <= 0) {
			return null;
		}

		const options =
			this.settings.image &&
			pointSettings(
				this.settings.image as NonNullable<DeltaSettings['image']>,
				'marginLeft',
				'marginRight',
				'marginTop',
				'marginBottom',
				'maxWidth',
				'maxHeight',
			);
		const left = options?.marginLeft ?? 0;
		const { width, height } = await fitImageSize(
			deltaDimension(block.attributes.width) ?? 'auto',
			deltaDimension(block.attributes.height) ?? 'auto',
			Math.min(
				this.innerWidth - left - (options?.marginRight ?? 0),
				options?.maxWidth ?? Infinity,
			),
			options?.maxHeight ?? Infinity,
			async () => dimensions,
		);

		const marginTop = options?.marginTop ?? 4;
		const marginBottom = options?.marginBottom ?? 1;
		const imageHeight = height;
		const imageWidth = width;
		const format = this.#resolveImageFormat(
			block.source,
			block.attributes.type,
		);

		return {
			type: 'image',
			source: block.source,
			format,
			width: imageWidth,
			imageHeight,
			marginLeft: left,
			marginTop,
			marginBottom,
			link: parseLink(block.attributes.link),
			height: imageHeight + marginTop + marginBottom,
		};
	}

	#resolveImageFormat(source: string, typeFromAttributes?: string): string {
		const fromAttributes = typeFromAttributes?.toUpperCase();
		if (fromAttributes === 'PNG' || fromAttributes === 'JPEG') {
			return fromAttributes;
		}
		if (fromAttributes === 'JPG') {
			return 'JPEG';
		}

		const extensionMatch = source
			.toLowerCase()
			.match(/\.([a-z0-9]+)(?:\?|#|$)/);
		const extension = extensionMatch?.[1];
		if (extension === 'png') return 'PNG';
		if (extension === 'jpg' || extension === 'jpeg') return 'JPEG';

		const configuredType = (this.settings.image?.type ?? 'PNG').toUpperCase();
		if (configuredType === 'JPEG' || configuredType === 'PNG') {
			return configuredType;
		}
		if (configuredType === 'JPG') return 'JPEG';
		return 'PNG';
	}

	#getListType(attributes: DeltaAttributes): ListType {
		return attributes.list === 'ordered' || attributes.list === 'bullet'
			? attributes.list
			: null;
	}
}

/** @internal One text layout context per grid, without per-cell node decoration. */
export class CellLayout extends RichTextFlow {
	constructor(renderer: Renderer) {
		super(renderer, []);
	}
	prepareCell(content: RichText, width: number, overflow: string) {
		const lines = this.cellLines(
			content,
			Math.min(width, this.maxWidth),
			overflow,
		);
		return {
			height: lines.reduce((sum, line) => sum + line.height, 0),
			render: (x: number, y: number) => {
				for (const line of lines) {
					this.renderLineUnit(line, x, y);
					y += line.height;
				}
			},
		};
	}
}

/** Adapt an insert-only Quill Delta to the same text, heading and list flow. */
export class Delta extends RichTextFlow {
	constructor(
		renderer: Renderer,
		delta: QuillDelta | DeltaOperation[],
		settings: DeltaSettings = {},
	) {
		super(renderer, deltaBlocks(delta), settings);
	}
}

export class Paragraph extends RichTextFlow {
	constructor(
		renderer: Renderer,
		content: RichText,
		settings: ParagraphSettings = {},
	) {
		super(renderer, [paragraphBlock(content)], {
			width:
				settings.textAlign === 'justify' ? undefined : renderer.contentWidth,
			...settings,
		});
	}
}

export class OrderedList extends RichTextFlow {
	constructor(
		renderer: Renderer,
		items: readonly ListItem[],
		settings: ListSettings = {},
	) {
		super(renderer, listBlocks(items, 'ordered'), {
			width:
				settings.textAlign === 'justify' ? undefined : renderer.contentWidth,
			...settings,
		});
	}
}

export class UnorderedList extends RichTextFlow {
	constructor(
		renderer: Renderer,
		items: readonly ListItem[],
		settings: ListSettings = {},
	) {
		super(renderer, listBlocks(items, 'unordered'), {
			width:
				settings.textAlign === 'justify' ? undefined : renderer.contentWidth,
			...settings,
		});
	}
}
