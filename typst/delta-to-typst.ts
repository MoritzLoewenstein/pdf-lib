import type {
	DeltaHeadings,
	DeltaOperation,
	ParsedImageBlock,
	QuillDelta,
} from '../shared/delta.ts';
import {
	autoLinkSegments,
	deltaBlocks,
	deltaDimension,
	deltaFontSize,
	deltaHeadingLevel,
	type parseDeltaBlocks,
	parseDeltaColor,
} from '../shared/delta.ts';
import { bundledFontFamily } from '../shared/font-assets.ts';
import {
	type HeadingLevel,
	headingStyle as resolveHeadingStyle,
} from '../shared/headings.ts';
import { type Length, points } from '../shared/length.ts';
import {
	type AutoLinkBehavior,
	type ColorInput,
	DEFAULT_FONT_SIZE,
	type ListOptions,
} from '../shared/types.ts';
import { parseLink } from '../shared/util.ts';

export type {
	DeltaAttributes,
	DeltaImageInsert,
	DeltaOperation,
	QuillDelta,
} from '../shared/delta.ts';

/** List indents and gaps are in points here, like other converter lengths. */
export interface DeltaToTypstOptions extends ListOptions {
	fontFamily?: string;
	fontSize?: Length;
	/** Override Quill heading styles by level. Sizes and margins are in points. */
	headings?: DeltaHeadings;
	/** Output level for Quill H1 (default 1). Other headings shift by the same amount, capped at H6. */
	headingLevelMax?: HeadingLevel;
	/** Typst language code, e.g. 'de' for German hyphenation. */
	language?: string;
	textAlign?: 'left' | 'justify';
	fallbackFont?: string;
	color?: ColorInput;
	linkColor?: ColorInput;
	/** How to annotate bare HTTP(S) URLs (default 'linkUnstyled'). */
	autoLinkBehavior?: AutoLinkBehavior;
	underlineLinks?: boolean;
	underlineThickness?: Length;
	lineHeight?: number;
	/** Map image insert URLs to local Typst asset paths. The converter does not fetch assets. */
	imagePath?: (source: string) => string | undefined;
}

export function quoted(value: string): string {
	// biome-ignore lint/suspicious/noControlCharactersInRegex: Escape control characters before inserting text into Typst source.
	return `"${value.replace(/["\\\x00-\x1f\x7f-\x9f\u2028\u2029]/g, (char) => `\\u{${char.charCodeAt(0).toString(16)}}`)}"`;
}

export function withLink(content: string, link: string | null): string {
	return link ? `#link(${quoted(link)})[${content}]` : content;
}

export function typstImageAlt(alt: unknown): string {
	return typeof alt === 'string' ? `, alt: ${quoted(alt)}` : '';
}

export function typstColor(value: unknown): string | undefined {
	const color = parseDeltaColor(value);
	if (!color) return undefined;
	return `rgb(${color.map((channel, i) => Math.round(i === 3 && Array.isArray(value) && channel <= 1 ? channel * 255 : channel)).join(', ')})`;
}

// Typst leading is the gap between font boxes, not the distance between baselines.
export function typstParagraphs(
	body: string,
	justify: boolean,
	factor: number,
): string {
	return `#context {\n let font-box = measure(text("H")).height\n set par(justify: ${justify}, leading: calc.max(0pt, text.size * ${factor} - font-box))\n [${body}]\n}`;
}

/** Convert insert-only Quill Delta content to Typst source without loading a PDF engine. */
export function deltaToTypst(
	delta: QuillDelta | DeltaOperation[],
	options: DeltaToTypstOptions = {},
): string {
	const { imagePath } = options;
	return deltaSource(deltaBlocks(delta), options, ({ source, attributes }) => {
		const path = imagePath?.(source);
		if (!path) throw new Error('Delta image requires a local Typst imagePath');
		const width = deltaDimension(attributes.width);
		const height = deltaDimension(attributes.height);
		return `#block[${withLink(`#image(${quoted(path)}${width ? `, width: ${width}pt` : ''}${height ? `, height: ${height}pt` : ''}, fit: "contain"${typstImageAlt(attributes.alt)})`, parseLink(attributes.link))}]`;
	});
}

export function deltaSource(
	blocks: ReturnType<typeof parseDeltaBlocks>,
	options: DeltaToTypstOptions,
	image: (block: ParsedImageBlock) => string,
	outerMargins = false,
): string {
	const {
		fontFamily: font = bundledFontFamily,
		language,
		fallbackFont = bundledFontFamily,
	} = options;
	const justify = options.textAlign === 'justify';
	const fontSize = deltaDimension(options.fontSize) ?? DEFAULT_FONT_SIZE;
	const fonts = (...families: string[]) =>
		`(${[...new Set([...families, fallbackFont, bundledFontFamily])].map(quoted).join(', ')},)`;
	const listStyles = [
		['list', options.unorderedList],
		['enum', options.orderedList],
	] as const;
	// Native nested lists start at the parent body's edge, past its marker track.
	const nestedRules = listStyles
		.flatMap(([kind, settings]) =>
			settings?.marginLeft === undefined
				? [`set ${kind}(indent: ${Math.max(0, 18 - fontSize)}pt);`]
				: [],
		)
		.join(' ');
	const style = `#set text(font: ${fonts(font)}, size: ${fontSize}pt, top-edge: "ascender", bottom-edge: "descender"${language ? `, lang: ${quoted(language)}` : ''}${options.color ? `, fill: ${typstColor(options.color) ?? 'black'}` : ''})`;
	const out = [
		...listStyles.map(
			([kind, settings]) =>
				`#set ${kind}(indent: ${points(settings?.marginLeft ?? 0)}pt)`,
		),
		...(nestedRules
			? listStyles.map(([kind]) => `#show ${kind}: it => { ${nestedRules} it }`)
			: []),
		'',
	];
	let listDepth = -1;
	let trailingMargin = 0;
	let blankLines = 0;
	let seenContent = false;
	let previousWasParagraph = false;
	// Emit a single weak gap: it drops at page start without collapsing consecutive blank lines.
	const gap = (size: number) => {
		const blanks = blankLines * fontSize;
		if (size || blanks) out.push(`#v(${size + blanks}pt, weak: true)`);
		blankLines = 0;
	};
	for (const block of blocks) {
		const { attributes } = block;
		if (block.type === 'image') {
			if (listDepth >= 0) out.push('', '#v(0.65em, weak: true)');
			gap(trailingMargin);
			trailingMargin = 0;
			out.push(image(block), '');
			seenContent = true;
			previousWasParagraph = false;
			listDepth = -1;
			continue;
		}
		const heading = deltaHeadingLevel(
			attributes.header,
			options.headingLevelMax,
		);
		const isList =
			attributes.list === 'ordered' || attributes.list === 'bullet';
		const headingStyle =
			heading && !isList
				? resolveHeadingStyle(heading, fontSize, options.headings?.[heading])
				: undefined;
		const baseSize = headingStyle?.fontSize ?? fontSize;
		const inheritedSize = deltaFontSize(attributes.size, baseSize);
		const body = autoLinkSegments(block.segments, options.autoLinkBehavior)
			.map(({ text, attributes: run, autoLink }) => {
				const style: string[] = [];
				if (run.bold ?? headingStyle?.weight === 'bold')
					style.push('weight: "bold"');
				else if (headingStyle) style.push('weight: "regular"');
				if (run.italic === true || run.cursive === true)
					style.push('style: "italic"');
				const runFont = typeof run.font === 'string' ? run.font : '';
				if (runFont) style.push(`font: ${fonts(runFont, font)}`);
				if (inheritedSize !== baseSize) style.push(`size: ${inheritedSize}pt`);
				const link = parseLink(run.link);
				const styledLink = link !== null && autoLink !== 'linkUnstyled';
				const linkColor =
					options.linkColor ?? (autoLink === 'link' ? '#1a0dab' : undefined);
				const color = typstColor(
					run.color ?? (styledLink ? linkColor : undefined),
				);
				if (color) style.push(`fill: ${color}`);
				const plain = `#text(${[...style, quoted(text.replace(/\r/g, ''))].join(', ')})`;
				const content = run.strike ? `#strike[${plain}]` : plain;
				const underline =
					run.underline === true ||
					(styledLink && (options.underlineLinks ?? autoLink === 'link'));
				if (!underline) return withLink(content, link);
				if (
					(runFont || font).toLowerCase() !== bundledFontFamily.toLowerCase()
				) {
					// Leave the offset automatic so Typst can use the custom font's metrics.
					const args =
						options.underlineThickness === undefined
							? ''
							: `(stroke: ${points(options.underlineThickness)}pt)`;
					return withLink(`#underline${args}[${content}]`, link);
				}
				const stroke = points(
					options.underlineThickness ?? inheritedSize * 0.05,
				);
				const offset = inheritedSize * 0.05 + stroke / 2;
				return withLink(
					`#underline(stroke: ${stroke}pt, offset: ${offset}pt)[${content}]`,
					link,
				);
			})
			.join('');

		if (isList) {
			gap(trailingMargin);
			trailingMargin = 0;
			const indent = Number.isSafeInteger(attributes.indent)
				? Math.max(0, attributes.indent)
				: 0;
			listDepth = Math.min(indent, listDepth + 1);
			out.push(
				`${'  '.repeat(listDepth)}${attributes.list === 'ordered' ? '+' : '-'} ${body || '#text("")'}`,
			);
			seenContent = true;
			previousWasParagraph = false;
			continue;
		}
		if (listDepth >= 0) {
			out.push('');
			trailingMargin += 0.65 * fontSize;
		}
		listDepth = -1;
		if (!body) {
			if (seenContent || !outerMargins) blankLines++;
			continue;
		}
		if (headingStyle) {
			const { fontSize: size, marginTop, marginBottom } = headingStyle;
			// Adjacent weak gaps would collapse. Emit their sum before the next block.
			gap(trailingMargin + (outerMargins && !seenContent ? 0 : marginTop));
			trailingMargin = marginBottom;
			out.push(
				`#[#show heading: set block(above: 0pt, below: 0pt)\n#heading(level: ${heading})[#text(size: ${size}pt)[${body}]]]`,
				'',
			);
		} else {
			// The weak gap replaces Typst's default paragraph spacing, so include it.
			gap(
				trailingMargin +
					(blankLines && previousWasParagraph ? 1.2 * fontSize : 0),
			);
			trailingMargin = 0;
			out.push(`#par[${body}]`, '');
		}
		seenContent = true;
		previousWasParagraph = !headingStyle;
	}
	if (!outerMargins) gap(trailingMargin);
	const spacingRules = listStyles.flatMap(([kind, settings]) =>
		settings?.gap
			? [`set ${kind}(spacing: par.leading + ${points(settings.gap)}pt)`]
			: [],
	);
	const body = spacingRules.length
		? `#context {\n ${spacingRules.join('\n ')}\n [${out.join('\n')}]\n}`
		: out.join('\n');
	return `${style}\n${options.lineHeight === undefined ? `#set par(justify: ${justify})\n${body}` : typstParagraphs(body, justify, options.lineHeight)}`;
}
