import type { TextOptionsLight } from 'jspdf';
import {
	referenceOverflow,
	referenceVerticalOverflow,
} from '../shared/contents.ts';
import { bundledFontFamily } from '../shared/font-assets.ts';
import { fontFace } from '../shared/font-face.ts';
import {
	applyTextDefaults,
	textSettings,
	transformText,
} from '../shared/headings.ts';
import { LayoutFitError } from '../shared/layout-diagnostics.ts';
import { points } from '../shared/length.ts';
import { fixedMargin } from '../shared/margins.ts';
import type { Resolved } from '../shared/node-settings.ts';
import {
	loadHyphenation,
	loadParagraphLayout,
	wrapHyphenatedText,
} from '../shared/paragraph-layout.ts';
import { pageOverflow } from '../shared/reference.ts';
import type { TextSettings } from '../shared/types.ts';
import { convertColor } from '../shared/util.ts';
import {
	canEncode,
	fontMetrics,
	standardTextWidth,
	warnMissingGlyph,
} from './font.ts';
import { addLink } from './Navigation.ts';
import { Node, setOpacity } from './Node.ts';
import type { Renderer } from './Renderer.ts';

interface LineLink {
	href: string;
	start: number;
	end: number;
}

interface TextBox {
	x: number;
	y: number;
	innerWidth: number;
	renderedHeight: number;
}

let graphemeSegmenter: Intl.Segmenter | undefined;

/**
 * @class Text
 * @description Text node for rendering text.
 */
export class Text extends Node {
	declare settings: Resolved<TextSettings, 'color'>;
	readonly #literal: string;
	get #text() {
		return (
			this.settings.pageParts?.map((part) => part.text).join('') ??
			this.#literal
		);
	}
	#lineLinks?: LineLink[][];
	#lines: string[] = [];
	#dimensions?: { w: number; h: number };
	#wordSpacing?: number[];
	#isPageFragment = false;
	#usesAvailableWidth: boolean;
	#hyphenate?: Awaited<ReturnType<typeof loadHyphenation>>;
	#inheritBottomMargin: boolean;
	constructor(text: string, settings: TextSettings = {}) {
		super(textSettings(settings));
		this.#inheritBottomMargin = settings.marginBottom === undefined;
		this.#usesAvailableWidth =
			settings.width === undefined && settings.textAlign === 'justify';
		this.#literal = transformText(text, settings);
	}

	protected onAttach(renderer: Renderer) {
		applyTextDefaults(this.settings, renderer, this.#inheritBottomMargin);
	}

	get #fontSize() {
		return this.settings.fontSize ?? this.renderer.fontSize;
	}

	setParent(parent: Node): this {
		const previous = this.parent;
		super.setParent(parent);
		if (
			this.#dimensions &&
			!this.#isPageFragment &&
			previous?.innerWidth !== parent.innerWidth
		)
			this.#splitLines();
		return this;
	}

	/** @internal Only root paragraphs keep their available width across pagination passes. */
	reuseLines(previous: Text): boolean {
		if (
			this.constructor !== Text ||
			previous.constructor !== Text ||
			this.settings.writingMode !== 'horizontal-tb' ||
			this.#text !== previous.#text ||
			this.#usesAvailableWidth !== previous.#usesAvailableWidth ||
			this.totalInsetX !== previous.totalInsetX
		)
			return false;
		const keys = Object.keys(this.settings) as (keyof TextSettings)[];
		if (
			keys.length !== Object.keys(previous.settings).length ||
			keys.some(
				(key) =>
					!Object.hasOwn(previous.settings, key) ||
					this.settings[key] !== previous.settings[key],
			)
		)
			return false;
		this.#lines = previous.#lines;
		this.#wordSpacing = previous.#wordSpacing;
		this.#dimensions = previous.#dimensions;
		return true;
	}

	async prepareForRender(): Promise<void> {
		if (this.#isPageFragment) return;
		if (
			this.renderer.useBundledFonts &&
			this.renderer.fontFamily(this.settings.fontFamily, this.settings) ===
				bundledFontFamily
		) {
			await this.renderer.prepareBundledFonts([fontFace(this.settings)]);
		} else if (this.settings.fontFamily) {
			await this.renderer.prepareStandardFonts(this.settings.fontFamily);
		}
		const nowrap = this.settings.whiteSpace === 'nowrap';
		if (!nowrap)
			this.#hyphenate = await loadHyphenation(
				this.settings.lang ?? this.renderer.lang,
			);
		if (
			!nowrap &&
			!this.settings.linkFactory &&
			this.settings.textAlign === 'justify' &&
			this.settings.writingMode === 'horizontal-tb' &&
			(this.#usesAvailableWidth || this.settings.width !== 'fit-content') &&
			this.innerWidth > 0
		) {
			await this.#justifyParagraphs();
			this.#limitLines(this.innerWidth);
			this.#mapLineLinks();
			this.#dimensions = this.#measureLines();
		} else {
			this.#splitLines();
		}
		if (
			this.settings.pageParts &&
			!this.settings.wrapReferences &&
			(this.#lines.length > 1 ||
				this.#lineWidth([this.#text]) > this.innerWidth + 0.01)
		)
			throw new LayoutFitError(pageOverflow, 'horizontal-overflow');
	}

	#mapLineLinks() {
		const parts = this.settings.pageParts;
		if (!parts?.some((part) => part.href)) return;
		// Wrapping can discard spaces and insert hyphens. Track the source
		// run across line breaks, keeping literal prefixes outside each link.
		const source = this.#text;
		let pos = 0;
		let part = 0;
		let limit = parts[0].text.length;
		this.#lineLinks = this.#lines.map((line) => {
			const links: LineLink[] = [];
			let active: LineLink | undefined;
			for (let i = 0; i < line.length; i++) {
				if (/\s/.test(line[i])) continue;
				while (pos < source.length && /\s/.test(source[pos])) pos++;
				if (line[i] === '-' && source[pos] !== '-') {
					if (active) active.end = i + 1;
					continue;
				}
				while (pos >= limit && part + 1 < parts.length) {
					limit += parts[++part].text.length;
					active = undefined;
				}
				const href = parts[part].href;
				if (active) active.end = i + 1;
				else if (href) {
					active = { href, start: i, end: i + 1 };
					links.push(active);
				}
				pos++;
			}
			return links;
		});
	}

	async #justifyParagraphs(): Promise<void> {
		const { layout, getLineText } = await loadParagraphLayout(this.#hyphenate);
		this.#setFont();
		const width = this.innerWidth;
		// The layout engine adds word and gap widths. Charge the spacing
		// after each character, then allow for the last one at the line edge.
		const tracking = this.settings.letterSpacing ?? 0;
		const measure = (text: string) =>
			this.#glyphWidth(text) + text.length * tracking;
		const lines: string[] = [];
		const wordSpacing: number[] = [];
		for (const text of this.#text.split(/\r?\n/)) {
			const result = layout(text, width + tracking, measure);
			if (result) {
				for (const line of result.lines) {
					lines.push(getLineText(result.paragraph, line));
					wordSpacing.push(line.wordSpacing);
				}
			} else {
				for (const line of this.#wrapText(text, width)) {
					lines.push(line);
					wordSpacing.push(0);
				}
			}
		}
		this.#lines = lines;
		this.#wordSpacing = wordSpacing;
	}

	#splitLines(): void {
		this.#wordSpacing = undefined;
		this.#setFont();
		if (
			this.settings.linkFactory &&
			this.settings.linkSample === undefined &&
			(this.settings.writingMode === 'horizontal-tb' || this.fixedHeight >= 0)
		) {
			// An explicit box reserves one line without wrapping the placeholder.
			this.#lines = [this.#text];
			this.#dimensions = { w: 0, h: this.#lineHeight(1) };
			return;
		}
		let splitLimit: number;
		if (this.settings.writingMode === 'sideways-lr') {
			const lines = this.#text.split(/\r?\n/);
			const padding = this.totalInsetY;
			const height = this.#getVerticalAvailableHeight();
			// Use the same padded measurement as the natural height before asking jsPDF to wrap.
			const w = this.#lineWidth(lines);
			if (w + padding <= height && !this.settings.lineClamp) {
				this.#lines = lines;
				this.#dimensions = { w, h: w ? this.#lineHeight(lines.length) : 0 };
				return;
			}
			splitLimit = Math.max(height - padding, 1);
		} else {
			const width =
				this.settings.width === 'fit-content'
					? Math.min(this.maxWidth, this.parent?.innerWidth ?? Infinity) -
						this.totalInsetX
					: this.innerWidth;
			splitLimit = width;
		}
		this.#lines =
			this.settings.whiteSpace === 'nowrap'
				? this.#text.split(/\r?\n/)
				: this.#wrapText(this.#text, splitLimit);
		this.#limitLines(splitLimit);
		this.#mapLineLinks();
		this.#dimensions = this.#measureLines();
	}

	#limitLines(width: number) {
		const { lineClamp, textOverflow, whiteSpace } = this.settings;
		const nowrap = whiteSpace === 'nowrap';
		if (!this.#needsExactWidth) return;
		const lines = this.#lines;
		let limit = lineClamp ?? Infinity;
		if (
			(textOverflow || lineClamp) &&
			this.fixedHeight >= 0 &&
			this.settings.writingMode === 'horizontal-tb'
		) {
			// Trim changes only the outer edges, not the distance between baselines.
			const metrics = this.#fontMetrics();
			const remaining =
				this.fixedHeight - this.totalInsetY - this.#lineHeight(1, metrics);
			const count = 1 + Math.floor((remaining + 1e-8) / metrics.lineAdvance);
			limit = Math.min(limit, Math.max(0, count));
		}
		const clamped = lines.length > limit;
		if (clamped) {
			lines.length = limit;
			if (this.#wordSpacing) this.#wordSpacing.length = limit;
		}
		// Emergency wrapping keeps at least one grapheme, even if it cannot
		// fit. Recover the final line's source before trimming earlier lines.
		const last = lines.length - 1;
		for (let i = last; i >= 0; i--) {
			const line = lines[i];
			const fillLast = clamped && i === last;
			if (!fillLast) {
				const spacing = this.#wordSpacing?.[i] ?? 0;
				const gaps = spacing ? (line.match(/[ \u00a0]/g)?.length ?? 0) : 0;
				if (this.#advance(line) + gaps * spacing <= width + 0.01) continue;
			}
			if (!textOverflow)
				throw new LayoutFitError(
					nowrap
						? 'Unwrapped text exceeds its available width.'
						: 'A grapheme exceeds its available width.',
					'horizontal-overflow',
				);
			lines[i] = this.#fitPrefix(
				fillLast && !nowrap ? this.#lastLineSource(last) : line,
				width,
				textOverflow === 'ellipsis' ? '…' : '',
			);
			if (this.#wordSpacing) this.#wordSpacing[i] = 0;
		}
	}

	// A soft wrap may leave room for part of the next word. Recover the
	// remaining paragraph, skipping spaces and hyphens introduced by wrapping.
	#lastLineSource(last: number) {
		const source = this.#text;
		let start = 0;
		for (let i = 0; i < last; i++) {
			for (const char of this.#lines[i]) {
				if (/\s/.test(char)) continue;
				while (/[^\S\n]/.test(source[start])) start++;
				if (char === '-' && source[start] !== '-') continue;
				start += char.length;
			}
			while (/[^\S\n]/.test(source[start])) start++;
			if (source[start] === '\n') start++;
		}
		const end = source.indexOf('\n', start);
		return source.slice(start, end < 0 ? undefined : end).trimEnd();
	}

	#fitPrefix(line: string, width: number, suffix: string) {
		if (suffix && this.#advance(suffix) > width) return '';
		graphemeSegmenter ??= new Intl.Segmenter(undefined, {
			granularity: 'grapheme',
		});
		const clusters = /\P{ASCII}/u.test(line)
			? graphemeSegmenter.segment(line)
			: undefined;
		let low = 0;
		let high = line.length;
		while (low < high) {
			const mid = Math.floor((low + high) / 2);
			const part = clusters?.containing(mid);
			const end = part ? part.index + part.segment.length : mid + 1;
			if (this.#advance(line.slice(0, end) + suffix) <= width) low = end;
			else high = part?.index ?? mid;
		}
		const prefix = line.slice(0, low);
		return suffix ? prefix.trimEnd() + suffix : prefix;
	}

	#wrapText(text: string, width: number): string[] {
		const hyphenate = this.#hyphenate;
		if (
			hyphenate ||
			this.settings.letterSpacing ||
			(this.#needsExactWidth &&
				(this.renderer.doc.getFont().isStandardFont ||
					width < this.#fontSize ||
					/\P{ASCII}/u.test(text)))
		) {
			return text
				.split(/\r?\n/)
				.flatMap((paragraph) =>
					wrapHyphenatedText(
						paragraph,
						width,
						(start, end, hyphenated) =>
							this.#advance(
								paragraph.slice(start, end) + (hyphenated ? '-' : ''),
							),
						hyphenate ?? (() => []),
					).map(
						(line) =>
							paragraph.slice(line.start, line.end) +
							(line.hyphenated ? '-' : ''),
					),
				);
		}
		return this.renderer.doc.splitTextToSize(text, width, {
			fontSize: this.#fontSize,
		});
	}

	#getVerticalAvailableHeight(): number {
		const renderedHeight =
			this.renderedAtHeight ??
			(this.fixedHeight !== -1
				? this.fixedHeight
				: (this.parent?.renderedAtHeight ?? null));
		return renderedHeight ?? this.renderer.contentHeight;
	}

	/**
	 * @description Calculate the height of a given text using the current font settings
	 * @param {String} text the text to calculate the height of
	 * @returns {Number} the height of the text
	 */
	calculateTextHeight(text: string | string[]): number {
		this.#setFont();
		const lines = Array.isArray(text) ? text : [text];
		return lines.some((line) => this.#hasAdvance(line))
			? this.#lineHeight(lines.length)
			: 0;
	}

	#hasAdvance(line: string) {
		// Blank lines count only when at least one glyph occupies space. Most
		// lines need just the first character, even for very long paragraphs.
		if (!line) return false;
		const { doc } = this.renderer;
		return (
			doc.getTextDimensions(line[0]).w > 0 ||
			(line.length > 1 && doc.getTextDimensions(line).w > 0)
		);
	}

	#lineHeight(count: number, metrics = this.#fontMetrics()) {
		const { ascent, descent, lineAdvance } = metrics;
		return ascent + descent + (count - 1) * lineAdvance;
	}

	get #needsExactWidth() {
		const { letterSpacing, textOverflow, whiteSpace } = this.settings;
		return Boolean(letterSpacing || textOverflow || whiteSpace === 'nowrap');
	}

	#glyphWidth(text: string): number {
		const { doc } = this.renderer;
		if (this.#needsExactWidth) {
			const font = doc.getFont();
			if (font.isStandardFont) {
				const width = standardTextWidth(this.renderer, text, this.#fontSize);
				if (width !== undefined) return width;
			} else if (
				typeof font.metadata.widthOfString === 'function' &&
				/^[\p{Script=Latin}\d\p{P} ]*$/u.test(text)
			) {
				// Skip jsPDF's Arabic shaper for Latin runs, but preserve its
				// unit-width rounding at exact wrap boundaries. #advance adds tracking.
				const size = this.#fontSize;
				return (font.metadata.widthOfString(text, size, 0) / size) * size;
			}
		}
		return doc.getTextWidth(text);
	}

	#advance(text: string) {
		return (
			this.#glyphWidth(text) +
			Math.max(0, text.length - 1) * (this.settings.letterSpacing ?? 0)
		);
	}

	#lineWidth(text: string[]) {
		if (this.#needsExactWidth)
			return text.reduce((w, line) => Math.max(w, this.#advance(line)), 0);
		// jsPDF accepts arrays of lines at runtime but declares only strings.
		const doc = this.renderer.doc;
		return (
			doc.getTextDimensions as (value: string | string[]) => { w: number }
		)(text).w;
	}

	#measureLines(lines = this.#lines) {
		if (
			this.settings.writingMode === 'horizontal-tb' &&
			(this.#usesAvailableWidth || this.settings.width !== 'fit-content')
		) {
			return { w: 0, h: this.calculateTextHeight(lines) };
		}
		this.#setFont();
		const w = this.#lineWidth(lines);
		return { w, h: w ? this.#lineHeight(lines.length) : 0 };
	}

	#fontMetrics() {
		return fontMetrics(
			this.renderer,
			this.#fontSize,
			this.settings.lineHeight,
			this.settings,
		);
	}

	get lines(): string[] {
		return this.#lines;
	}

	/** @internal Height of the smallest nonempty fragment. */
	get minimumFragmentHeight(): number {
		const line = this.lines.find((line) => line.trim());
		if (line && this.lines.length === 1 && this.#dimensions)
			return Math.max(this.minHeight, this.#dimensions.h + this.totalInsetY);
		return Math.max(
			this.minHeight,
			(line ? this.calculateTextHeight(line) : 0) + this.totalInsetY,
		);
	}

	get splittable(): boolean {
		return (
			(this.settings.breakInside ??
				(this.settings.headingLevel ? 'avoid' : 'auto')) === 'auto' &&
			this.fixedHeight < 0 &&
			this.settings.writingMode !== 'sideways-lr'
		);
	}

	split(startingY: number, extraMargin = 0, atPageStart = false): Text[] {
		if (!this.splittable || !this.lines.length) return [this];
		const pageHeight = this.renderer.doc.internal.pageSize.height;
		let y = startingY + (atPageStart ? 0 : this.flowMarginTop);
		if (y + this.height <= pageHeight + 1e-8) return [this];
		const freshY = this.renderer.totalPageMargins + extraMargin;
		const padding = this.totalInsetY;
		this.#setFont();
		const metrics = this.#fontMetrics();
		const height = (count: number, hasAdvance: boolean) =>
			Math.max(
				this.minHeight,
				(hasAdvance ? this.#lineHeight(count, metrics) : 0) + padding,
			);
		const parts: string[][] = [];
		let current: string[] = [];
		let hasAdvance = false;
		for (const line of this.lines) {
			hasAdvance ||= this.#hasAdvance(line);
			if (y + height(current.length + 1, hasAdvance) > pageHeight + 1e-8) {
				if (current.length) parts.push(current);
				current = [];
				y = freshY;
				hasAdvance = this.#hasAdvance(line);
				if (y + height(1, hasAdvance) > pageHeight + 1e-8)
					throw new LayoutFitError('A text line does not fit in a page body.');
			}
			current.push(line);
		}
		parts.push(current);
		if (parts.length === 1) return [this];
		let offset = 0;
		return parts.map((lines, i) => {
			const last = i === parts.length - 1;
			const part = new Text(lines.join('\n'), {
				...this.settings,
				pageParts: undefined,
				width: this.width,
				breakInside: 'avoid',
				marginTop: i === 0 ? this.settings.marginTop : 0,
				marginBottom: last ? this.settings.marginBottom : 0,
				breakAfter: last ? this.breakAfter : 'auto',
				fillLastPage: last && this.settings.fillLastPage,
			}).attach(this.renderer);
			part.#lines = lines;
			part.#lineLinks = this.#lineLinks?.slice(offset, offset + lines.length);
			part.#dimensions = part.#measureLines();
			part.#wordSpacing = this.#wordSpacing?.slice(
				offset,
				offset + lines.length,
			);
			part.#isPageFragment = true;
			offset += lines.length;
			return part;
		});
	}

	get flowMarginTop(): number {
		return fixedMargin(this.settings.marginTop);
	}
	get flowMarginBottom(): number {
		return this.settings.marginBottom;
	}
	get totalHeight(): number {
		return (
			this.flowMarginTop +
			(this.fixedHeight >= 0
				? this.fixedHeight + this.flowMarginBottom
				: super.totalHeight)
		);
	}

	get height(): number {
		const textDimensions = this.#dimensions ?? this.#measureLines();
		const textHeight =
			this.settings.writingMode === 'sideways-lr'
				? textDimensions.w
				: textDimensions.h;
		return Math.max(textHeight + this.totalInsetY, this.minHeight);
	}

	get width(): number {
		if (
			this.settings.width === 'fit-content' &&
			this.#usesAvailableWidth &&
			this.settings.writingMode === 'horizontal-tb'
		) {
			return Math.min(
				this.maxWidth,
				this.parent?.innerWidth ?? this.renderer.contentWidth,
			);
		}
		if (this.settings.width === 'fit-content') {
			const textDimensions =
				this.#dimensions ??
				this.#measureLines(this.#lines.length ? this.#lines : [this.#text]);
			const visualWidth =
				this.settings.writingMode === 'sideways-lr'
					? textDimensions.h
					: textDimensions.w;
			return Math.min(
				this.maxWidth,
				this.parent?.innerWidth ?? Infinity,
				visualWidth + points('0.1mm') + this.totalInsetX,
			);
		}
		return super.width;
	}

	/**
	 * @description Set the font of the text
	 * @private
	 */
	#setFont(): void {
		this.renderer.doc.setFontSize(this.#fontSize);
		const family = this.renderer.fontFamily(
			this.settings.fontFamily,
			this.settings,
			this.warnings,
		);
		const style = fontFace(this.settings);
		// A parent can measure text before registration and render-time validation.
		if (this.settings.fontFamily && !this.renderer.hasFontFamily(family))
			return;
		const pending =
			family === bundledFontFamily &&
			!this.renderer.doc.getFontList()[family]?.includes(style);
		this.renderer.doc.setFont(
			pending ? this.renderer.doc.getFont().fontName : family,
			style,
		);
	}

	/**
	 *
	 * @param {Number} x x offset of the rendering
	 * @param {Number} y y offset of the rendering
	 * @param {Boolean} lastElementOfDocument is this the last element of the document
	 * @async
	 */
	async render(
		x: number,
		y: number,
		lastElementOfDocument = false,
		atPageStart = false,
	): Promise<void> {
		if (!atPageStart) y += this.flowMarginTop;
		await super.render(x, y, lastElementOfDocument);
		if (
			this.settings.writingMode === 'sideways-lr' &&
			(this.fixedHeight !== -1 ||
				(this.settings.fillLastPage && lastElementOfDocument))
		) {
			// Rewrap when the render supplies a height, not when the text itself sized the box.
			this.#splitLines();
		}
		// A repeated header can have a different box on each page.
		const box = {
			x,
			y,
			innerWidth: this.innerWidth,
			renderedHeight: this.renderedAtHeight ?? this.height,
		};
		const {
			linkFactory,
			linkSample,
			linkTarget = this.settings.href,
		} = this.settings;
		if (linkFactory && linkTarget) {
			const id = linkTarget.slice(1);
			this.renderer.navigation.defer(
				this.renderer.doc,
				id,
				({ pageNumber }) => {
					const lines = [
						this.renderer.linkText(
							linkFactory,
							id,
							pageNumber,
							this.renderer.doc.getNumberOfPages(),
						),
					];
					this.#setFont();
					const width = this.#lineWidth(lines);
					// Single-line height is fixed by the font in jsPDF.
					if (
						linkSample !== undefined &&
						lines[0] !== linkSample &&
						width !== this.#lineWidth([this.#text])
					) {
						this.renderer.changedLinks.add(`#${id}`);
						return;
					}
					if (this.settings.writingMode === 'sideways-lr') {
						if (width > box.renderedHeight - this.totalInsetY + 0.01)
							throw new LayoutFitError(
								referenceVerticalOverflow,
								'vertical-overflow',
							);
					} else if (width > box.innerWidth + 0.01) {
						throw new LayoutFitError(referenceOverflow, 'horizontal-overflow');
					}
					this.#drawText(box, lines);
				},
			);
			return;
		}
		this.#drawText(box, this.#lines, this.#dimensions);
	}

	#drawText(
		box: TextBox,
		lines: string[],
		dimensions = this.#measureLines(lines),
	) {
		if (!lines.length) return;
		this.#setFont();
		if (
			!this.renderer.useBundledFonts &&
			lines.some(
				(line) => line && !canEncode(this.renderer.doc.getFont(), line),
			)
		) {
			warnMissingGlyph(this.warnings);
		}
		const [red, green, blue, alpha] = convertColor(this.settings.color);
		this.renderer.doc.setTextColor(red, green, blue);
		if (alpha !== undefined) setOpacity(this.renderer.doc, alpha);
		// PDF character spacing persists across text objects, even if the
		// next jsPDF text call omits charSpace.
		if (this.settings.letterSpacing) this.renderer.doc.saveGraphicsState();
		this.#drawLines(box, lines, dimensions);
		if (this.settings.letterSpacing) this.renderer.doc.restoreGraphicsState();
		if (alpha !== undefined) setOpacity(this.renderer.doc, 1);
	}

	#drawLines(
		{ x, y, innerWidth, renderedHeight }: TextBox,
		lines: string[],
		dimensions: { w: number; h: number },
	) {
		const { ascent, descent, lineAdvance } = this.#fontMetrics();
		const textOptions: TextOptionsLight = {
			align: this.settings.textAlign,
			baseline: 'alphabetic',
			lineHeightFactor: lineAdvance / this.#fontSize,
		};
		const tracking = this.settings.letterSpacing ?? 0;
		if (tracking) textOptions.charSpace = tracking;
		if (
			textOptions.align === 'justify' &&
			this.settings.whiteSpace === 'nowrap'
		)
			textOptions.align = 'left';
		let textX =
			x +
			this.insets.left +
			(this.settings.textAlign === 'right'
				? innerWidth
				: this.settings.textAlign === 'center'
					? innerWidth / 2
					: 0);
		let textY =
			this.settings.writingMode === 'sideways-lr'
				? y + renderedHeight - this.insets.bottom
				: y + this.insets.top;
		const rotated = this.settings.writingMode === 'sideways-lr';
		const alignContent =
			this.settings.alignContent ?? (rotated ? 'center' : 'start');
		const crossAxisFactor =
			alignContent === 'end' ? 1 : alignContent === 'center' ? 0.5 : 0;
		if (rotated) {
			const innerLeft = x + this.insets.left;
			const { w: advance, h: rotatedTextWidth } = dimensions;
			const freeSpace = Math.max(innerWidth - rotatedTextWidth, 0);
			textX = innerLeft + freeSpace * crossAxisFactor;
			textOptions.align = 'left';
			textOptions.angle = 90;
			const spare = Math.max(0, textY - y - this.insets.top - advance);
			if (this.settings.textAlign === 'center') textY -= spare / 2;
			else if (this.settings.textAlign === 'right') textY -= spare;
		} else {
			if (
				textOptions.align === 'justify' &&
				this.settings.linkFactory === undefined
			) {
				// Without maxWidth, jsPDF justifies to the full page width.
				textOptions.maxWidth = innerWidth;
			}
			if (crossAxisFactor) {
				const innerHeight = renderedHeight - this.totalInsetY;
				textY += Math.max(innerHeight - dimensions.h, 0) * crossAxisFactor;
			}
		}
		// The baseline offset follows the text's cross axis, not the page's Y axis.
		if (rotated) textX += ascent;
		else textY += ascent;
		const { doc } = this.renderer;
		if (this.#lineLinks) {
			const align = this.settings.textAlign;
			const factor = align === 'right' ? 1 : align === 'center' ? 0.5 : 0;
			for (const [i, links] of this.#lineLinks.entries()) {
				const left = factor ? textX - this.#advance(lines[i]) * factor : textX;
				const spacing = this.#wordSpacing?.[i] ?? 0;
				const advance = (text: string) =>
					this.#advance(text) +
					spacing * (text.match(/[ \u00a0]/g)?.length ?? 0);
				for (const { href, start, end } of links) {
					addLink(
						this.renderer,
						href,
						left + advance(lines[i].slice(0, start)) + (start ? tracking : 0),
						textY - ascent + lineAdvance * i,
						advance(lines[i].slice(start, end)),
						ascent + descent,
					);
				}
			}
		}
		if (this.#wordSpacing) {
			const options = tracking ? { charSpace: tracking } : undefined;
			for (const [i, line] of lines.entries()) {
				const baseline = textY + i * lineAdvance;
				const spacing = this.#wordSpacing[i];
				if (spacing === 0) {
					doc.text(line, textX, baseline, options);
					continue;
				}
				let x = textX;
				for (const piece of line.split(/(?<=[ \u00a0])/u)) {
					doc.text(piece, x, baseline, options);
					x += this.#glyphWidth(piece) + piece.length * tracking + spacing;
				}
			}
			return;
		}
		if (
			!rotated &&
			this.#needsExactWidth &&
			(textOptions.align === 'center' || textOptions.align === 'right')
		) {
			// jsPDF includes the trailing character space for some fonts and
			// ignores character spacing entirely for others.
			const factor = textOptions.align === 'center' ? 0.5 : 1;
			textOptions.align = 'left';
			for (const [i, line] of lines.entries())
				doc.text(
					line,
					textX - factor * this.#advance(line),
					textY + i * lineAdvance,
					textOptions,
				);
			return;
		}
		if (rotated && lines.length > 1 && this.settings.textAlign !== 'left') {
			// jsPDF's native center/right offsets the page X coordinate before rotating.
			const factor =
				this.settings.textAlign === 'center'
					? 0.5
					: this.settings.textAlign === 'right'
						? 1
						: 0;
			const advance = dimensions.w;
			const innerHeight = renderedHeight - this.totalInsetY;
			for (const [i, line] of lines.entries()) {
				const lineX = textX + i * lineAdvance;
				const lineWidth = this.#advance(line);
				if (
					this.settings.textAlign === 'justify' &&
					this.settings.whiteSpace !== 'nowrap' &&
					i < lines.length - 1 &&
					lineWidth < innerHeight
				) {
					const words = [...line.matchAll(/\S+/g)];
					if (words.length > 1) {
						// Move whole words along the rotated baseline; keep spacing within each word intact.
						const extraGap = (innerHeight - lineWidth) / (words.length - 1);
						for (const [j, word] of words.entries()) {
							const offset =
								this.#glyphWidth(line.slice(0, word.index)) +
								word.index * tracking +
								j * extraGap;
							doc.text(word[0], lineX, textY - offset, textOptions);
						}
						continue;
					}
				}
				doc.text(
					line,
					lineX,
					textY - (advance - lineWidth) * factor,
					textOptions,
				);
			}
			return;
		}
		doc.text(lines, textX, textY, textOptions);
	}
}
