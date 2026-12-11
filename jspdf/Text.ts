import { Font, FontNames } from '@depup/pdf-lib__standard-fonts';
import type { TextOptionsLight } from 'jspdf';
import type { HeadingLevel } from '../shared/headings.ts';
import { textHeadingSettings } from '../shared/headings.ts';
import { LayoutFitError } from '../shared/layout-diagnostics.ts';
import {
	loadHyphenation,
	loadParagraphLayout,
	wrapHyphenatedText,
} from '../shared/paragraph-layout.ts';
import type { TextSettings } from '../shared/types.ts';
import { convertColor } from '../shared/util.ts';
import { Node } from './Node.ts';
import type { Renderer } from './Renderer.ts';

const standardFontNames = new Set<string>(Object.values(FontNames));

/**
 * @class Text
 * @description Text node for rendering text.
 */
export class Text extends Node {
	#text: string;
	#lines: string[] = [];
	#wordSpacing?: number[];
	#isPageFragment = false;
	#usesAvailableWidth: boolean;
	#hyphenate?: Awaited<ReturnType<typeof loadHyphenation>>;
	constructor(renderer: Renderer, text: string, settings: TextSettings = {}) {
		settings = textHeadingSettings(
			settings,
			renderer.fontSize,
			renderer.headings,
		);
		super(renderer, { ...settings, width: settings.width ?? 'fit-content' });
		this.#usesAvailableWidth =
			settings.width === undefined && settings.textAlign === 'justify';
		this.settings.fontSize = this.settings.fontSize ?? renderer.fontSize;
		this.settings.fontWeight = settings.fontWeight || 'normal';
		this.settings.fontFamily = settings.fontFamily || undefined;
		this.settings.color = settings.color || '#000000';
		this.settings.textAlign = settings.textAlign || 'left';
		this.settings.textOrientation = settings.textOrientation || 'horizontal';
		this.#text = text;
	}

	/**
	 * @description Set the parent of the text node.
	 * @param {Node} parent the parent of the text node
	 */
	setParent(parent: Node): this {
		super.setParent(parent);
		//splitlines needs to be called after the parent is set, because the parent is being used to calculate the width
		if (!this.#isPageFragment) this.#splitLines();
		return this;
	}

	async prepareForRender(): Promise<void> {
		if (this.#isPageFragment) return;
		if (!this.settings.fontFamily) {
			await this.renderer.prepareDefaultFont?.();
		}
		this.#hyphenate = await loadHyphenation(this.renderer.language);
		if (
			this.settings.textAlign === 'justify' &&
			this.settings.textOrientation === 'horizontal' &&
			(this.#usesAvailableWidth || typeof this.settings.width === 'number') &&
			this.innerWidth > 0
		) {
			await this.#justifyParagraphs();
		} else {
			this.#splitLines();
		}
	}

	async #justifyParagraphs(): Promise<void> {
		const { layout, getLineText } = await loadParagraphLayout(
			this.renderer.language,
		);
		this.#setFont();
		const { doc } = this.renderer;
		const width = this.renderer.toPDFUnit(this.innerWidth);
		const measure = (text: string) => doc.getTextWidth(text);
		const lines: string[] = [];
		const wordSpacing: number[] = [];
		for (const text of this.#text.split(/\r?\n/)) {
			const result = layout(text, width, measure);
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

	/**
	 * @description Split the text into lines
	 * @private
	 */
	#splitLines(): void {
		this.#wordSpacing = undefined;
		this.#setFont();
		let splitLimit: number;
		if (this.settings.textOrientation === 'bottom-to-top') {
			const lines = this.#text.split(/\r?\n/);
			const padding = this.renderer.toPDFUnit(this.totalInsetY);
			const height = this.#getVerticalAvailableHeight();
			// Use the same padded measurement as the natural height before asking jsPDF to wrap.
			if (this.#textDimensions(lines).w + padding <= height) {
				this.#lines = lines;
				return;
			}
			splitLimit = Math.max(height - padding, 1);
		} else {
			const width =
				this.settings.width === 'fit-content'
					? Math.min(this.maxWidth, this.parent?.innerWidth ?? Infinity) -
						this.totalInsetX
					: this.innerWidth;
			splitLimit = this.renderer.toPDFUnit(width);
		}
		this.#lines = this.#wrapText(this.#text, splitLimit);
	}

	#wrapText(text: string, width: number): string[] {
		const { doc } = this.renderer;
		if (this.#hyphenate) {
			return text
				.split(/\r?\n/)
				.flatMap((paragraph) =>
					wrapHyphenatedText(
						paragraph,
						width,
						(start, end, hyphenated) =>
							doc.getTextWidth(
								paragraph.slice(start, end) + (hyphenated ? '-' : ''),
							),
						this.#hyphenate,
					).map(
						(line) =>
							paragraph.slice(line.start, line.end) +
							(line.hyphenated ? '-' : ''),
					),
				);
		}
		return doc.splitTextToSize(text, width, {
			fontSize: this.renderer.toPt(
				this.renderer.toPDFUnit(this.settings.fontSize),
			),
		});
	}

	#getVerticalAvailableHeight(): number {
		const renderedHeight =
			this.renderedAtHeight ??
			(this.fixedHeight !== -1
				? this.fixedHeight
				: (this.parent?.renderedAtHeight ?? null));
		if (renderedHeight !== null) return renderedHeight;

		const totalPageMargins =
			typeof this.renderer.totalPageMargins === 'number'
				? this.renderer.totalPageMargins
				: 0;
		return this.renderer.doc.internal.pageSize.height - totalPageMargins;
	}

	/**
	 * @description Calculate the height of a given text using the current font settings
	 * @param {String} text the text to calculate the height of
	 * @returns {Number} the height of the text
	 */
	calculateTextHeight(text: string | string[]): number {
		this.#setFont();
		return this.#textDimensions(text).h;
	}

	#textDimensions(text: string | string[]) {
		// jsPDF accepts arrays of lines at runtime but declares only strings.
		const doc = this.renderer.doc;
		const { w } = (
			doc.getTextDimensions as (value: string | string[]) => {
				w: number;
				h: number;
			}
		)(text);
		if (!w) return { w, h: 0 };
		const { ascent, descent, lineAdvance } = this.#fontMetrics();
		return {
			w,
			h:
				ascent +
				descent +
				(Array.isArray(text) ? text.length - 1 : 0) * lineAdvance,
		};
	}

	#fontMetrics() {
		const font = this.renderer.doc.getFont();
		const bounds = standardFontNames.has(font.postScriptName)
			? Font.load(font.postScriptName as FontNames).FontBBox
			: undefined;
		const size = this.renderer.toPDFUnit(this.settings.fontSize);
		const ascent =
			((bounds?.[3] ?? font.metadata.ascender ?? 800) * size) / 1000;
		const descent =
			(-(bounds?.[1] ?? font.metadata.decender ?? -200) * size) / 1000;
		const lineAdvance = Math.max(
			size * this.renderer.doc.getLineHeightFactor(),
			ascent + descent,
		);
		return {
			ascent,
			descent,
			lineAdvance,
		};
	}

	get lines(): string[] {
		return this.#lines;
	}

	/** @internal Height of the smallest nonempty fragment. */
	get minimumFragmentHeight(): number {
		const line = this.lines.find((line) => line.trim());
		return Math.max(
			this.minHeight,
			(line ? this.calculateTextHeight(line) : 0) +
				this.renderer.toPDFUnit(this.totalInsetY),
		);
	}

	get splittable(): boolean {
		return (
			(this.settings.breakInside ??
				(this.settings.headingLevel ? 'avoid' : 'auto')) === 'auto' &&
			this.fixedHeight < 0 &&
			this.settings.textOrientation !== 'bottom-to-top'
		);
	}

	split(startingY: number, extraMargin = 0, atPageStart = false): Text[] {
		if (!this.splittable || !this.lines.length) return [this];
		const pageHeight = this.renderer.doc.internal.pageSize.height;
		const freshY = this.renderer.totalPageMargins + extraMargin;
		const padding = this.renderer.toPDFUnit(this.totalInsetY);
		const height = (lines: string[]) =>
			Math.max(this.minHeight, this.calculateTextHeight(lines) + padding);
		let y = startingY + (atPageStart ? 0 : this.flowMarginTop);
		const parts: string[][] = [];
		let current: string[] = [];
		for (const line of this.lines) {
			if (y + height([...current, line]) > pageHeight + 1e-8) {
				if (current.length) parts.push(current);
				current = [];
				y = freshY;
				if (y + height([line]) > pageHeight + 1e-8)
					throw new LayoutFitError('A text line does not fit in a page body.');
			}
			current.push(line);
		}
		parts.push(current);
		if (parts.length === 1) return [this];
		let offset = 0;
		return parts.map((lines, i) => {
			const last = i === parts.length - 1;
			const part = new Text(this.renderer, lines.join('\n'), {
				...this.settings,
				width: this.width,
				breakInside: 'avoid',
				marginTop: i === 0 ? this.settings.marginTop : 0,
				marginBottom: last ? this.settings.marginBottom : 0,
				breakAfter: last ? this.breakAfter : 'auto',
				fillLastPage: last && this.settings.fillLastPage,
			});
			part.#lines = lines;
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
		return this.renderer.toPDFUnit(this.settings.marginTop ?? 0);
	}
	get flowMarginBottom(): number {
		return this.renderer.toPDFUnit(this.settings.marginBottom);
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
		this.#setFont();
		const textDimensions = this.#textDimensions(this.#lines);
		const textHeight =
			this.settings.textOrientation === 'bottom-to-top'
				? textDimensions.w
				: textDimensions.h;
		return Math.max(
			textHeight + this.renderer.toPDFUnit(this.totalInsetY),
			this.minHeight,
		);
	}

	get width(): number {
		if (
			this.#usesAvailableWidth &&
			this.settings.textOrientation === 'horizontal'
		) {
			return Math.min(
				this.maxWidth,
				this.parent?.innerWidth ?? this.renderer.contentWidth,
			);
		}
		if (this.settings.width === 'fit-content') {
			this.#setFont();
			const textDimensions = this.#textDimensions(
				this.#lines.length > 0 ? this.#lines : this.#text,
			);
			const visualWidth =
				this.settings.textOrientation === 'bottom-to-top'
					? textDimensions.h
					: textDimensions.w;
			return Math.min(
				this.maxWidth,
				this.parent?.innerWidth ?? Infinity,
				this.renderer.fromPDFUnit(visualWidth + 0.1) + this.totalInsetX,
			);
		}
		return super.width;
	}

	/**
	 * @description Set the font of the text
	 * @private
	 */
	#setFont(): void {
		this.renderer.doc.setFontSize(
			this.renderer.toPt(this.renderer.toPDFUnit(this.settings.fontSize)),
		);
		const defaultFont = this.renderer.defaultFont;
		const font =
			this.settings.fontFamily ??
			(defaultFont && this.renderer.doc.getFontList?.()[defaultFont]
				? defaultFont
				: undefined);
		this.renderer.doc.setFont(font, this.settings.fontWeight);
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
			this.settings.textOrientation === 'bottom-to-top' &&
			(this.fixedHeight !== -1 ||
				(this.settings.fillLastPage && lastElementOfDocument))
		) {
			// Rewrap when the render supplies a height, not when the text itself sized the box.
			this.#splitLines();
		}
		this.#setFont();
		const fontColor = convertColor(this.settings.color) as [
			number,
			number,
			number,
			number?,
		];
		this.renderer.doc.setTextColor(...fontColor);
		const { ascent, lineAdvance } = this.#fontMetrics();
		const textOptions: TextOptionsLight = {
			align: this.settings.textAlign,
			baseline: 'alphabetic',
			lineHeightFactor:
				lineAdvance / this.renderer.toPDFUnit(this.settings.fontSize),
		};
		let textX =
			x +
			this.renderer.toPDFUnit(this.insets.left) +
			(this.settings.textAlign === 'right'
				? this.renderer.toPDFUnit(this.innerWidth)
				: this.settings.textAlign === 'center'
					? this.renderer.toPDFUnit(this.innerWidth) / 2
					: 0);
		const renderedHeight = this.renderedAtHeight ?? this.height;
		let textY =
			this.settings.textOrientation === 'bottom-to-top'
				? y + renderedHeight - this.renderer.toPDFUnit(this.insets.bottom)
				: y + this.renderer.toPDFUnit(this.insets.top);
		const rotated = this.settings.textOrientation === 'bottom-to-top';
		const verticalAlign =
			this.settings.verticalAlign ?? (rotated ? 'middle' : 'top');
		const crossAxisFactor =
			verticalAlign === 'bottom' ? 1 : verticalAlign === 'middle' ? 0.5 : 0;
		if (rotated) {
			const innerLeft = x + this.renderer.toPDFUnit(this.insets.left);
			const innerWidth = this.renderer.toPDFUnit(this.innerWidth);
			const { w: advance, h: rotatedTextWidth } = this.#textDimensions(
				this.#lines,
			);
			const freeSpace = Math.max(innerWidth - rotatedTextWidth, 0);
			textX = innerLeft + freeSpace * crossAxisFactor;
			textOptions.align = 'left';
			textOptions.angle = 90;
			const spare = Math.max(
				0,
				textY - y - this.renderer.toPDFUnit(this.insets.top) - advance,
			);
			if (this.settings.textAlign === 'center') textY -= spare / 2;
			else if (this.settings.textAlign === 'right') textY -= spare;
		} else {
			if (this.settings.textAlign === 'justify') {
				// Without maxWidth, jsPDF justifies to the full page width.
				textOptions.maxWidth = this.renderer.toPDFUnit(this.innerWidth);
			}
			if (crossAxisFactor) {
				const innerHeight =
					renderedHeight - this.renderer.toPDFUnit(this.totalInsetY);
				textY +=
					Math.max(innerHeight - this.calculateTextHeight(this.#lines), 0) *
					crossAxisFactor;
			}
		}
		// The baseline offset follows the text's cross axis, not the page's Y axis.
		if (rotated) textX += ascent;
		else textY += ascent;
		const { doc } = this.renderer;
		if (this.#wordSpacing) {
			for (const [i, line] of this.#lines.entries()) {
				const baseline = textY + i * lineAdvance;
				const spacing = this.#wordSpacing[i];
				if (spacing === 0) {
					doc.text(line, textX, baseline);
					continue;
				}
				let x = textX;
				for (const piece of line.split(/(?<=[ \u00a0])/u)) {
					doc.text(piece, x, baseline);
					x += doc.getTextWidth(piece) + spacing;
				}
			}
			return;
		}
		if (
			rotated &&
			this.#lines.length > 1 &&
			this.settings.textAlign !== 'left'
		) {
			// jsPDF's native center/right offsets the page X coordinate before rotating.
			const factor =
				this.settings.textAlign === 'center'
					? 0.5
					: this.settings.textAlign === 'right'
						? 1
						: 0;
			const advance = this.#textDimensions(this.#lines).w;
			const innerHeight =
				renderedHeight - this.renderer.toPDFUnit(this.totalInsetY);
			for (const [i, line] of this.#lines.entries()) {
				const lineX = textX + i * lineAdvance;
				const lineWidth = doc.getTextWidth(line);
				if (
					this.settings.textAlign === 'justify' &&
					i < this.#lines.length - 1 &&
					lineWidth < innerHeight
				) {
					const words = [...line.matchAll(/\S+/g)];
					if (words.length > 1) {
						// Move whole words along the rotated baseline; keep spacing within each word intact.
						const extraGap = (innerHeight - lineWidth) / (words.length - 1);
						for (const [j, word] of words.entries()) {
							const offset =
								doc.getTextWidth(line.slice(0, word.index)) + j * extraGap;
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
		doc.text(this.#lines, textX, textY, textOptions);
	}
}

export class Heading extends Text {
	constructor(
		renderer: Renderer,
		level: HeadingLevel,
		text: string,
		settings: TextSettings = {},
	) {
		super(renderer, text, { ...settings, headingLevel: level });
	}
}

const heading = (
	level: HeadingLevel,
): (new (
	renderer: Renderer,
	text: string,
	settings?: TextSettings,
) => Heading) =>
	class extends Heading {
		constructor(renderer: Renderer, text: string, settings?: TextSettings) {
			super(renderer, level, text, settings);
		}
	};

export const [H1, H2, H3, H4, H5, H6] = ([1, 2, 3, 4, 5, 6] as const).map(
	heading,
);
