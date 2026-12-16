import type { FontNames } from '@depup/pdf-lib__standard-fonts';
import {
	autoLinkSegments,
	type DeltaAttributes,
	deltaDimension,
	deltaHeadingLevel,
	type ParsedImageBlock,
	type ParsedLineBlock,
	type parseDeltaBlocks,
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
import { pageOverflow } from '../shared/reference.ts';
import {
	nestedListSettings,
	paragraphBlock,
	type RichText,
} from '../shared/rich-text.ts';
import { isPlainCell } from '../shared/table.ts';
import type { DeltaSettings, FontFaceOptions } from '../shared/types.ts';
import { convertColor, parseLink } from '../shared/util.ts';
import {
	canEncode,
	fontMetrics,
	type PdfFont,
	warnMissingGlyph,
} from './font.ts';
import { addLink } from './Navigation.ts';
import { Node, setOpacity } from './Node.ts';
import type { Renderer } from './Renderer.ts';

export type {
	DeltaAttributes,
	DeltaImageInsert,
	DeltaOperation,
	QuillDelta,
} from '../shared/delta.ts';

type ListType = 'ordered' | 'bullet' | null;
type ResolvedColor = ReturnType<typeof convertColor>;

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
	ascent: number;
	leading: number;
	id?: string;
	decorationThickness?: number;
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
	width: number;
	marginLeft: number;
	marginTop: number;
	marginBottom: number;
	link: string | null;
	height: number;
}

type DeltaRenderUnit = DeltaLineUnit | DeltaImageUnit;

function unitHeight(unit: DeltaRenderUnit) {
	return unit.marginTop + unit.height + unit.marginBottom;
}

let graphemeSegmenter: Intl.Segmenter | undefined;

function graphemes(text: string) {
	graphemeSegmenter ??= new Intl.Segmenter(undefined, {
		granularity: 'grapheme',
	});
	return graphemeSegmenter.segment(text);
}

export class RichTextFlow extends Node {
	declare settings: Resolved<ReturnType<typeof richTextSettings>>;
	/** @internal */
	readonly blocks: ReturnType<typeof parseDeltaBlocks>;
	#units: DeltaRenderUnit[] = [];
	#contentHeight = 0;
	#preparedWidth?: number;
	#hyphenate?: Awaited<ReturnType<typeof loadHyphenation>>;
	#fallbackOverride?: string;
	#fallbackFont?: string;
	#fontColor: ResolvedColor;
	#linkColor: ResolvedColor;
	#textLayoutCache = new Map<string, Omit<DeltaTextRun, 'style'>>();

	constructor(
		blocks: ReturnType<typeof parseDeltaBlocks>,
		settings: DeltaSettings = {},
	) {
		super(richTextSettings(settings));
		this.blocks = blocks;
		this.#fallbackOverride = settings.fallbackFont;
		this.#fontColor = convertColor(this.settings.color);
		this.#linkColor = convertColor(this.settings.linkStyle.color);
	}

	protected onAttach(renderer: Renderer) {
		this.settings.fontSize ??= renderer.fontSize;
	}

	get #fontSize() {
		return this.settings.fontSize ?? this.renderer.fontSize;
	}

	get splittable(): boolean {
		return true;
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
		let spacing = super.flowMarginBottom;
		for (let i = this.#units.length - 1; i >= 0; i--) {
			const unit = this.#units[i];
			if (unit.type === 'image') return spacing;
			if (!unit.blank) return spacing + unit.marginBottom;
			spacing += unit.height;
		}
		// An entirely blank flow already counts all its lines in flowMarginTop.
		return super.flowMarginBottom;
	}

	protected heightForRender(): number {
		return this.flowHeight;
	}

	async prepareForRender(
		cellOverflow?: string,
		parentItem?: { trackStart: number; textOffset: number },
	): Promise<void> {
		if (this.#preparedWidth === this.width) return;

		if (this.settings.fontFamily)
			await this.renderer.prepareStandardFonts(this.settings.fontFamily);
		const blocks = this.blocks;
		const faces = new Set<DeltaTextStyle['fontStyle']>();
		const headings = blocks.map((block) => {
			if (block.type === 'image') return undefined;
			const list = this.#getListType(block.attributes);
			const level =
				!list &&
				deltaHeadingLevel(
					block.attributes.header,
					this.settings.headingStartLevel,
				);
			const heading = level
				? resolveHeadingStyle(level, this.#fontSize, {
						...this.renderer.headings?.[level],
						...this.settings.headings?.[level],
					})
				: undefined;
			if (this.renderer.useBundledFonts) {
				if (list === 'ordered')
					this.collectFace(faces, runStyle(block.attributes));
				for (const { attributes } of block.segments)
					this.collectFace(faces, runStyle(attributes, heading));
			}
			return heading;
		});
		if (faces.size) await this.renderer.prepareBundledFonts(faces);
		const units: DeltaRenderUnit[] = [];
		this.#hyphenate = await loadHyphenation(
			this.settings.language ?? this.renderer.language,
		);
		const paragraphLayout =
			this.settings.textAlign === 'justify' && !cellOverflow
				? await loadParagraphLayout(this.#hyphenate)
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
				this.#fontSize,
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
		let previous: DeltaLineUnit | undefined;
		for (const [index, block] of blocks.entries()) {
			if (block.type === 'image') {
				previous = undefined;
				const imageUnit = images[index];
				if (imageUnit) units.push(imageUnit);
				continue;
			}

			const headingStyle = headings[index];
			this.#fallbackFont = this.#fallbackOverride;
			if (!this.#fallbackFont) {
				const styles = this.#fallbackStyles(block, headingStyle);
				if (styles)
					this.#fallbackFont = await this.renderer.prepareBundledFonts(styles);
			}
			const item = listItems[index];
			let placement:
				| { marker: DeltaListMarker; textOffset: number; gap: number }
				| undefined;
			if (item) {
				const { marker, group, number, depth } = item;
				const key = group.type === 'ordered' ? 'orderedList' : 'unorderedList';
				const list = this.settings[key];
				const defaults = this.renderer[key];
				const indent = list?.paddingLeft ?? defaults?.paddingLeft;
				const parent = listOffsets[depth - 1] ?? parentItem;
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
					gap:
						number > 1
							? points(this.settings.gap ?? list?.gap ?? defaults?.gap ?? 0)
							: 0,
				};
			}
			const lineUnits = this.#createLineUnits(block, {
				headingStyle,
				item: placement,
				paragraphLayout,
				cellOverflow,
			});
			if (block.id && lineUnits.length) lineUnits[0].id = block.id;
			const first = lineUnits[0];
			if (first && !first.blank) {
				const style =
					headingStyle ?? (item ? undefined : this.settings.paragraph);
				const last = lineUnits[lineUnits.length - 1];
				last.marginBottom = points(style?.marginBottom ?? 0);
				first.marginTop += Math.max(
					points(style?.marginTop ?? 0),
					previous?.marginBottom ?? 0,
				);
				if (previous) {
					previous.marginBottom = 0;
					if (!first.heading && !previous.heading)
						first.marginTop += first.leading;
				}
				previous = last;
			}
			units.push(...lineUnits);
			if (item && block.sublists) {
				for (const { list: child } of block.sublists) {
					if (!child.blocks.length) continue;
					// Nested lists share the outer box, so apply padding in the marker track.
					const { paddingLeft, ...settings } = nestedListSettings(
						this.settings,
						child.settings,
					);
					const key =
						child.blocks[0].attributes.list === 'ordered'
							? 'orderedList'
							: 'unorderedList';
					const nested = new RichTextFlow(child.blocks, {
						...settings,
						[key]: { paddingLeft },
						width: this.innerWidth,
						maxWidth: this.innerWidth,
					}).attach(this.renderer);
					nested.warnings = this.warnings;
					await nested.prepareForRender(cellOverflow, listOffsets[item.depth]);
					// Paginate only after all markers, styles and offsets are resolved.
					units.push(...nested.#units);
				}
			}
		}

		this.#textLayoutCache.clear();
		this.#setPreparedUnits(units);
	}

	protected collectFace(
		faces: Set<DeltaTextStyle['fontStyle']>,
		face: FontFaceOptions,
		cellText?: string,
	) {
		const style = fontFace(face);
		if (faces.has(style)) return;
		const family = this.renderer.fontFamily(this.settings.fontFamily, face);
		if (
			family === bundledFontFamily ||
			(cellText &&
				!canEncode(
					this.renderer.doc.setFont(family, style).getFont(),
					cellText,
				))
		)
			faces.add(style);
	}

	#fallbackStyles(block: ParsedLineBlock, headingStyle?: FontFaceOptions) {
		const { doc } = this.renderer;
		const previous = doc.getFont();
		const segments = block.segments.map(({ text, attributes }) => ({
			text: text.replace(/\r/g, ''),
			style: this.#styleFromAttributes(
				attributes,
				false,
				this.#fontSize,
				headingStyle,
			),
		}));
		const needsFallback = segments.some(
			({ text, style }) =>
				text.length > 0 &&
				!canEncode(doc.setFont(style.font, style.fontStyle).getFont(), text),
		);
		doc.setFont(previous.fontName, previous.fontStyle);
		if (needsFallback && !this.renderer.useBundledFonts) {
			warnMissingGlyph(this.warnings);
			return;
		}
		if (needsFallback) {
			// A grapheme can start in one styled segment and end in another.
			return new Set(segments.map(({ style }) => style.fontStyle));
		}
	}

	protected cellLines(content: RichText, width: number, cellOverflow: string) {
		const block = paragraphBlock(content);
		// The grid prepares the required faces before laying out any cells.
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
			let height = unitHeight(unit);
			if (index > checkedThrough && unit.type === 'line' && unit.heading) {
				let groupHeight = height;
				// Keep all heading lines and intervening blanks with the first content line or image.
				for (let next = index + 1; next < this.#units.length; next++) {
					const following = this.#units[next];
					checkedThrough = next;
					groupHeight += unitHeight(following);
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
			if (currentY + height - bottom - (pageStart ? top : 0) > pageHeight) {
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
			const first = units[0];
			if (index && first.type === 'line' && first.marginTop)
				units[0] = { ...first, marginTop: 0 };
			const last = units.at(-1);
			if (!isLastChunk && last?.type === 'line' && last.marginBottom)
				units[units.length - 1] = { ...last, marginBottom: 0 };
			const splitNodeSettings: DeltaSettings = {
				...this.settings,
				fallbackFont: this.#fallbackOverride,
				width: this.width,
				marginBottom: isLastChunk ? this.settings.marginBottom : 0,
				marginTop: index === 0 ? this.settings.marginTop : 0,
			};
			const splitNode = new RichTextFlow(this.blocks, splitNodeSettings).attach(
				this.renderer,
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
				currentY += top + unit.height + unit.marginBottom;
				pageStart = false;
				continue;
			}

			pageStart = false;
			const imageX = contentX + unit.marginLeft;
			const imageY = currentY + unit.marginTop;
			await this.renderer.renderImage(
				unit.source,
				imageX,
				imageY,
				unit.width,
				unit.height,
			);
			if (unit.link) {
				addLink(
					this.renderer,
					unit.link,
					imageX,
					imageY,
					unit.width,
					unit.height,
				);
			}
			currentY += unitHeight(unit);
		}
	}

	#setPreparedUnits(units: DeltaRenderUnit[]): void {
		this.#units = units;
		this.#contentHeight = this.#units.reduce(
			(sum, unit) => sum + unitHeight(unit),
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
		if (item && textOffset >= width)
			throw new LayoutFitError(
				'List padding and marker leave no room for text.',
				'horizontal-overflow',
			);
		const availableTextWidth = Math.max(
			width - textOffset,
			cellOverflow || item ? 0 : 1,
		);
		const baseFontSize = headingStyle?.fontSize ?? this.#fontSize;
		const tokens = this.#segmentsToTokens(
			autoLinkSegments(
				block.segments,
				this.settings.autoLinkBehavior ?? this.renderer.autoLinkBehavior,
			),
			baseFontSize,
			headingStyle,
		);
		const heading = headingStyle !== undefined;
		const { textAlign } = this.settings;
		const justify = textAlign === 'justify';
		const align = textAlign === 'right' ? 1 : textAlign === 'center' ? 0.5 : 0;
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
			if (
				block.pageLabel &&
				(units.length || lineWidth > availableTextWidth + 0.01)
			)
				throw new LayoutFitError(pageOverflow, 'horizontal-overflow');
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
			const face =
				lineRuns[0]?.spans[0] ??
				this.#styleFromAttributes({}, false, baseFontSize, headingStyle);
			this.renderer.doc.setFont(face.font, face.fontStyle);
			const { ascent, descent, lineAdvance } = fontMetrics(
				this.renderer,
				baseFontSize,
				this.settings.lineHeight,
			);
			const box = ascent + descent;
			const leading = lineAdvance - box;
			const blank = block.segments.length === 0 && !item;
			const marginTop = units.length ? leading : (item?.gap ?? 0);
			units.push({
				type: 'line',
				ascent,
				leading,
				decorationThickness: this.settings.textDecorationThickness,
				runs: lineRuns,
				height: blank ? lineAdvance : box,
				textOffset:
					textOffset +
					align * Math.max(0, availableTextWidth - lineWidth + trailingWidth),
				heading,
				blank,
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
			if (
				!whitespace &&
				wordSpacing === undefined &&
				width > availableTextWidth + 0.01 &&
				// A missing glyph may be replaced by a symbol wider than one em.
				(item || spans.map((span) => span.text).join('') === text)
			)
				throw new LayoutFitError(
					'Text does not fit within the available width.',
					'horizontal-overflow',
				);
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
			if (align) trailingWidth = whitespace ? trailingWidth + width : 0;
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
			wrapped = wrapHyphenatedText(
				source,
				availableTextWidth,
				(start, end, hyphenated) => {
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
				cellOverflow,
			);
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
			return units;
		}

		for (let index = 0; index < tokens.length; index++) {
			const token = tokens[index];
			if (!token.whitespace && (index === 0 || tokens[index - 1].whitespace)) {
				// Formatting and link boundaries are not word breaks.
				let end = index;
				let width = 0;
				while (end < tokens.length && !tokens[end].whitespace) {
					const part = tokens[end++];
					width += this.#measureText(part.text, part.style);
				}
				const limit = availableTextWidth + 0.01;
				if (width > limit && cellOverflow)
					throw new LayoutFitError(cellOverflow, 'horizontal-overflow');
				if (lineRuns.length && lineWidth + width > limit) pushLine(true);
				if (width <= limit) {
					for (; index < end; index++) {
						const part = tokens[index];
						addRun(part.text, part.style);
					}
					index--;
					continue;
				}
			}
			let remainder = token.text;
			while (remainder.length > 0) {
				if (token.whitespace && lineRuns.length === 0 && units.length) {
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

				const [head, tail] = this.#splitTextToFit(
					remainder,
					token.style,
					remainingWidth,
					lineRuns.length === 0,
				);
				if (head.length === 0) {
					pushLine(true);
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

		return units;
	}

	#segmentsToTokens(
		segments: ReturnType<typeof autoLinkSegments>,
		baseFontSize: number,
		heading: FontFaceOptions | undefined,
	): DeltaToken[] {
		const tokens: DeltaToken[] = [];
		const text = segments
			.map((segment) => segment.text.replace(/\r/g, ''))
			.join('');
		const clusters = /[\u0080-\uFFFF]/.test(text) ? graphemes(text) : undefined;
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
				: (part.match(/\s+|\S+/g) ?? []);
			let token: DeltaToken | undefined;
			for (const piece of pieces) {
				const whitespace = /^[^\S\u00a0\u2007\u202f]+$/.test(piece);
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
		emptyLine: boolean,
	): [string, string] {
		const ends = /[\u0080-\uFFFF]/.test(text)
			? Array.from(graphemes(text), (item) => item.index + item.segment.length)
			: undefined;
		const offset = (index: number) => (ends ? ends[index - 1] : index);

		let low = 1;
		let high = ends?.length ?? text.length;
		let fitLength = emptyLine ? 1 : 0;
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

		if (fitLength === 0) return ['', text];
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
		baseFontSize = this.#fontSize,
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
			attributes.color === undefined
				? styledLink
					? this.#linkColor
					: this.#fontColor
				: convertColor(attributes.color);

		return {
			font: this.renderer.fontFamily(
				this.settings.fontFamily,
				style,
				this.warnings,
			),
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
			font.isStandardFont &&
			this.renderer.standardFonts
		) {
			// WinAnsi text is emitted with Tj, without kerning adjustments.
			// jsPDF's approximate, kerned widths can make the next span overlap.
			const { Font, Encodings } = this.renderer.standardFonts;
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

	protected setTextColor(color = this.#fontColor): void {
		this.renderer.doc.setTextColor(color[0], color[1], color[2]);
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
			a.color[2] === b.color[2] &&
			a.color[3] === b.color[3]
		);
	}

	protected renderLineUnit(unit: DeltaLineUnit, x: number, y: number): void {
		if (unit.id) this.renderer.navigation.mark(this.renderer.doc, unit.id, y);
		const baselineY = y + unit.ascent;

		if (unit.marker) {
			const alpha = (
				unit.marker.type === 'text'
					? unit.marker.style.color
					: unit.marker.color
			)[3];
			if (alpha !== undefined) setOpacity(this.renderer.doc, alpha);
			if (unit.marker.type === 'text') {
				this.#applyFont(unit.marker.style);
				this.setTextColor(unit.marker.style.color);
				this.renderer.doc.text(
					unit.marker.text,
					x + unit.marker.xOffset,
					baselineY,
				);
			} else {
				const fontSize = unit.runs[0]?.style.fontSize ?? this.#fontSize;
				this.renderer.doc.setFillColor(
					unit.marker.color[0],
					unit.marker.color[1],
					unit.marker.color[2],
				);
				this.renderer.doc.circle(
					x + unit.marker.xOffset + unit.marker.width / 2,
					baselineY - fontSize * 0.3,
					unit.marker.radius,
					'F',
				);
			}
			if (alpha !== undefined) setOpacity(this.renderer.doc, 1);
		}

		let currentX = x + unit.textOffset;
		for (const run of unit.runs) {
			const alpha = run.style.color[3];
			if (alpha !== undefined) setOpacity(this.renderer.doc, alpha);
			this.#applyFont(run.style);
			this.setTextColor(run.style.color);
			let spanX = currentX;
			let underline: { offset: number; thickness: number } | undefined;
			const gaps: [start: number, end: number][] = [];
			for (const span of run.spans) {
				this.renderer.doc.setFont(span.font, span.fontStyle);
				if (run.style.underline) {
					const font = this.renderer.doc.getFont();
					// Keep the same underline position and thickness across mixed fonts.
					if (span === run.spans[0]) {
						const standard = font.isStandardFont
							? this.renderer.standardFonts?.Font.load(
									font.postScriptName as FontNames,
								)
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
				this.renderer.doc.text(span.text, spanX, baselineY);
				spanX += span.width;
			}
			if (run.spans.at(-1)?.font !== run.style.font) this.#applyFont(run.style);

			if (run.style.link) {
				addLink(
					this.renderer,
					run.style.link,
					currentX,
					y,
					run.width,
					unit.height,
				);
			}
			if (run.style.underline) {
				const doc = this.renderer.doc;
				const fontHeight = doc.getFontSize();
				const thickness =
					unit.decorationThickness ??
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
				const strikeY = baselineY - em * 0.3;
				doc.setDrawColor(
					run.style.color[0],
					run.style.color[1],
					run.style.color[2],
				);
				doc.setLineWidth(unit.decorationThickness ?? em * 0.05);
				doc.line(currentX, strikeY, spanX, strikeY);
			}

			if (alpha !== undefined) setOpacity(this.renderer.doc, 1);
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
		const available = this.innerWidth - left - (options?.marginRight ?? 0);
		const { width, height } = await fitImageSize(
			deltaDimension(block.attributes.width) ?? 'auto',
			deltaDimension(block.attributes.height) ?? 'auto',
			Math.min(available, options?.maxWidth ?? Infinity),
			options?.maxHeight ?? Infinity,
			async () => dimensions,
		);

		const marginTop = options?.marginTop ?? 4;
		const marginBottom = options?.marginBottom ?? 1;
		const align = this.settings.textAlign;
		const offset = align === 'right' ? 1 : align === 'center' ? 0.5 : 0;

		return {
			type: 'image',
			source: block.source,
			width,
			height,
			marginLeft: left + offset * (available - width),
			marginTop,
			marginBottom,
			link: parseLink(block.attributes.link),
		};
	}

	#getListType(attributes: DeltaAttributes): ListType {
		return attributes.list === 'ordered' || attributes.list === 'bullet'
			? attributes.list
			: null;
	}
}

/** @internal One text layout context per grid, without per-cell node decoration. */
export class CellLayout extends RichTextFlow {
	constructor() {
		super([]);
	}
	async prepareCellFonts(cells: readonly { content: RichText }[]) {
		if (!this.renderer.useBundledFonts) return;
		const previous = this.renderer.doc.getFont();
		const faces = new Set<DeltaTextStyle['fontStyle']>();
		for (const { content } of cells) {
			if (typeof content === 'string') {
				if (content) this.collectFace(faces, {}, content);
			} else {
				for (const run of content)
					if (run.text) this.collectFace(faces, run, run.text);
			}
			if (faces.size === 4) break;
		}
		this.renderer.doc.setFont(previous.fontName, previous.fontStyle);
		if (faces.size) await this.renderer.prepareBundledFonts(faces);
	}
	prepareCell(content: RichText, width: number, overflow: string) {
		width = Math.min(width, this.maxWidth);
		// A single literal that fits needs neither word breaking nor styled runs.
		if (isPlainCell(content)) {
			const { doc, fontSize } = this.renderer;
			const family = this.renderer.fontFamily(undefined, {}, this.warnings);
			const font = doc
				.setFont(family, 'normal')
				.setFontSize(fontSize)
				.getFont();
			if (
				!font.isStandardFont &&
				canEncode(font, content) &&
				doc.getTextWidth(content) <= width
			) {
				const { ascent, descent } = fontMetrics(this.renderer, fontSize);
				return {
					height: ascent + descent,
					render: (x: number, y: number) => {
						doc.setFont(family, 'normal').setFontSize(fontSize);
						this.setTextColor();
						doc.text(content, x, y + ascent);
					},
				};
			}
		}
		const lines = this.cellLines(content, width, overflow);
		return {
			height: lines.reduce((sum, line) => sum + unitHeight(line), 0),
			render: (x: number, y: number) => {
				for (const line of lines) {
					this.renderLineUnit(line, x, y + line.marginTop);
					y += unitHeight(line);
				}
			},
		};
	}
}
