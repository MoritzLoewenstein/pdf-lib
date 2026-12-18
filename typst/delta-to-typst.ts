import type {
	DeltaOperation,
	ParsedImageBlock,
	ParsedLineBlock,
	QuillDelta,
} from '../shared/delta.ts';
import {
	autoLinkSegments,
	deltaBlocks,
	deltaDimension,
	deltaHeadingLevel,
	type parseDeltaBlocks,
	runStyle,
} from '../shared/delta.ts';
import { bundledFontFamily } from '../shared/font-preset.ts';
import {
	type HeadingLevel,
	type Headings,
	headingStyle as resolveHeadingStyle,
	type TextBoxSettings,
	textEdges,
} from '../shared/headings.ts';
import { type Length, points } from '../shared/length.ts';
import { richTextSettings } from '../shared/node-settings.ts';
import type { OrderedList, UnorderedList } from '../shared/nodes.ts';
import {
	pageDigits,
	pageOverflow,
	type Reference,
} from '../shared/reference.ts';
import {
	paragraphMargins,
	resolveLineHeight,
	validateListOptions,
} from '../shared/rich-text.ts';
import {
	type AutoLinkBehavior,
	type ColorInput,
	DEFAULT_FONT_SIZE,
	type DeltaSettings,
	type FontFaceOptions,
	type LinkStyle,
	type ListOptions,
	type ParagraphStyle,
} from '../shared/types.ts';
import { convertColor, parseLink } from '../shared/util.ts';

export type {
	DeltaAttributes,
	DeltaImageInsert,
	DeltaOperation,
	QuillDelta,
} from '../shared/delta.ts';

/** List indents and gaps are in points here, like other converter lengths. */
export interface DeltaToTypstOptions extends ListOptions {
	paragraph?: ParagraphStyle;
	fontFamily?: string;
	fontSize?: Length;
	/** Override Quill heading styles by level. Sizes and margins are in points. */
	headings?: Headings;
	/** Output level for Quill H1 (default 1). Other headings shift by the same amount, capped at H6. */
	headingStartLevel?: HeadingLevel;
	/** BCP 47 language tag, e.g. 'de-AT' for Austrian German. */
	lang?: string;
	textAlign?: 'left' | 'center' | 'right' | 'justify';
	fallbackFont?: string;
	color?: ColorInput;
	linkStyle?: LinkStyle;
	/** How to annotate bare HTTP(S) URLs (default 'linkUnstyled'). */
	autoLinkBehavior?: AutoLinkBehavior;
	textDecorationThickness?: Length;
	lineHeight?: number;
	image?: DeltaSettings['image'];
	/** Map image insert URLs to local Typst asset paths. The converter does not fetch assets. */
	imagePath?: (source: string) => string | undefined;
}

export function quoted(value: string): string {
	// biome-ignore lint/suspicious/noControlCharactersInRegex: Escape control characters before inserting text into Typst source.
	return `"${value.replace(/["\\\x00-\x1f\x7f-\x9f\u2028\u2029]/g, (char) => `\\u{${char.charCodeAt(0).toString(16)}}`)}"`;
}

export function pageExpression(
	part: Exclude<Reference, { field: 'title' }>,
): string {
	const total = 'str(counter(page).final().first())';
	if (part.field === 'totalPages') return total;
	const digits = pageDigits(part) ?? `${total}.len()`;
	const location = part.href
		? `{ let dest = ${firstTarget(part.href.slice(1))}; if dest != none { dest.location().page() } else if pdf-lib-final { locate(${targetLabel(part.href.slice(1))}).page() } else { 1 } }`
		: 'here().page()';
	return `{ let n = str(${location}); "0" * calc.max(0, ${digits} - n.len()) + n }`;
}

export function pageLabelSource(expression: string, width?: number) {
	if (width === undefined)
		return `#layout(region => { let value = ${expression}; if measure(value).width > region.width + 0.01pt { panic("${pageOverflow}") }; value })`;
	return `#context { let value = ${expression}; if measure(value).width > ${width + 0.01}pt { panic("${pageOverflow}") }; value }`;
}

export function targetLabel(id: string) {
	return `label(${quoted(`pdf-lib-target:${id}`)})`;
}

// Probes and the first layout pass may not contain the target yet.
export function firstTarget(id: string) {
	return `query(${targetLabel(id)}).at(0, default: none)`;
}

export function withLink(content: string, link: string | null): string {
	if (!link) return content;
	if (!link.startsWith('#')) return `#link(${quoted(link)})[${content}]`;
	const id = link.slice(1);
	// Lay out the body before reporting a missing target: it can contain the target itself.
	return `#context { let body = [${content}]; let dest = ${firstTarget(id)}; if dest != none { link(dest.location(), body) } else { body; if pdf-lib-final { context { let _ = locate(${targetLabel(id)}) } } } }`;
}

export function typstLanguage(tag: string) {
	const { language, region, script } = new Intl.Locale(tag.trim());
	// Typst only accepts alpha-2 regions. Reset an inherited region on overrides.
	return `lang: ${quoted(language ?? 'und')}, region: ${region?.length === 2 ? quoted(region) : 'none'}, script: ${script ? quoted(script) : 'auto'}, hyphenate: true`;
}

export function typstImageAlt(alt: unknown): string {
	return typeof alt === 'string' ? `, alt: ${quoted(alt)}` : '';
}

export function typstColor(value: unknown): string | undefined {
	if (value == null) return;
	const [r, g, b, alpha] = convertColor(value);
	return `rgb(${Math.round(r)}, ${Math.round(g)}, ${Math.round(b)}${alpha === undefined ? '' : `, ${Math.round(alpha * 255)}`})`;
}

// Source Sans 3's ascender and descender span 1.424 em in every bundled face.
export const bundledFontBoxEm = 1.424;

// Typst measures both edges upwards from the baseline. Center the natural
// Source Sans box (1.024em above, 0.4em below) in the requested line height.
export function bundledEdges(
	factor: number | 'factor',
	style?: TextBoxSettings,
) {
	if (factor === 'factor')
		return 'top-edge: (factor / 2 + 0.312) * 1em, bottom-edge: (0.312 - factor / 2) * 1em';
	const edges = style && textEdges(style);
	const top = edges?.top ? `"${edges.top}"` : `${factor / 2 + 0.312}em`;
	const bottom = edges?.bottom
		? `"${edges.bottom}"`
		: `${0.312 - factor / 2}em`;
	return `top-edge: ${top}, bottom-edge: ${bottom}`;
}

// Only the outer edges change. Subtract this gap once from the stacked
// line heights and restore it between adjacent lines in Typst.
export function bundledLeading(
	style: TextBoxSettings & { fontWeight?: string },
	factor: number,
) {
	const edges = textEdges(style);
	if (!edges) return 0;
	// Source Sans 3 variable faces have identical upright and italic metrics.
	const heights = {
		ascender: 1.024,
		'cap-height': 0.66,
		'x-height': style.fontWeight === 'bold' ? 0.496 : 0.485,
	};
	const top = edges.top ? heights[edges.top] : factor / 2 + 0.312;
	const bottom = edges.bottom
		? edges.bottom === 'baseline'
			? 0
			: -0.4
		: 0.312 - factor / 2;
	return factor - (top - bottom);
}

export function typstParagraphs(
	body: string,
	justify: boolean | 'justified',
	factor: number | 'factor',
	bundled = false,
): string {
	const paragraph = `#set par(justify: ${justify}, leading: 0pt)`;
	if (bundled)
		return `${paragraph}\n#set text(${bundledEdges(factor)})\n${body}`;
	return `${paragraph}\n#context {
	 let ascent = measure(text(top-edge: "ascender", bottom-edge: "baseline", "H")).height
	 let height = measure(text(top-edge: "ascender", bottom-edge: "descender", "H")).height
	 let advance = text.size * ${factor}
	 let line-ascent = ascent + (advance - height) / 2
	 set text(top-edge: line-ascent, bottom-edge: line-ascent - advance)
	 [${body}]
	}`;
}

/** Convert insert-only Quill Delta content to Typst source without loading a PDF engine. */
export function deltaToTypst(
	delta: QuillDelta | readonly DeltaOperation[],
	options: DeltaToTypstOptions = {},
): string {
	validateListOptions(options);
	const { imagePath } = options;
	const { image, linkStyle } = richTextSettings({
		image: options.image,
		linkStyle: options.linkStyle,
	});
	const source = deltaSource(
		deltaBlocks(delta),
		{
			...options,
			linkStyle,
			paragraph: paragraphMargins(options.paragraph),
			lineHeight: resolveLineHeight(options.lineHeight),
		},
		({ source, attributes }) => {
			const path = imagePath?.(source);
			if (!path)
				throw new Error('Delta image requires a local Typst imagePath');
			const width = deltaDimension(attributes.width);
			const height = deltaDimension(attributes.height);
			const natural = `image(${quoted(path)}${width ? `, width: ${width}pt` : ''}${height ? `, height: ${height}pt` : ''})`;
			const maxWidth =
				image?.maxWidth === undefined
					? 'size.width'
					: `calc.min(size.width, ${points(image.maxWidth)}pt)`;
			const heightLimit =
				image?.maxHeight === undefined
					? ''
					: `, ${points(image.maxHeight)}pt / natural.height`;
			const art = `#image(${quoted(path)}, width: natural.width * scale, height: natural.height * scale, fit: "stretch"${typstImageAlt(attributes.alt)})`;
			return `#pad(left: ${points(image?.marginLeft ?? 0)}pt, right: ${points(image?.marginRight ?? 0)}pt, top: ${points(image?.marginTop ?? 4)}pt, bottom: ${points(image?.marginBottom ?? 1)}pt)[#layout(size => {
  let natural = measure(${natural})
  let scale = calc.min(1, ${maxWidth} / natural.width${heightLimit})
  [${withLink(art, parseLink(attributes.link))}]
})]`;
		},
	);
	return source.includes('pdf-lib-final')
		? `#[#let pdf-lib-final = true\n${source}]`
		: source;
}

export const textOverflow = 'Text does not fit within the available width.';

// Native list layout knows the marker column width, including multi-digit labels.
// Measure slightly beyond the limit because Typst caps reported widths at the constraint.
const wrapRule = `#let pdf-lib-wrap(body) = layout(size => {
  let fits(content) = measure(par(justify: false, content), width: size.width + 0.01pt).width <= size.width + 0.005pt
  if size.width > 0pt {
    if fits(body) { return body }
    // Retry across style boundaries if no single run exceeds the width.
    for all in (false, true) {
      let wrapped = {
        show regex("[^ ]+"): it => context {
          if all or measure(it).width > size.width {
            it.text.clusters().map(c => text(c)).join(box(width: 0pt))
            if all { box(width: 0pt) }
          } else { it }
        }
        body
      }
      if fits(wrapped) { return wrapped }
    }
  }
  panic("${textOverflow}")
})`;

type ParagraphOptions = DeltaToTypstOptions & {
	lineHeight: number;
	fontExpression?: (name: string) => string;
	useBundledFonts?: boolean;
	bundledBase?: boolean;
};

export function paragraphStyle(
	options: ParagraphOptions,
	resolveFont?: (face: FontFaceOptions) => string,
) {
	const {
		fontFamily: font = bundledFontFamily,
		lang,
		fallbackFont,
		useBundledFonts = true,
	} = options;
	const justify = options.textAlign === 'justify';
	const fontSize = deltaDimension(options.fontSize) ?? DEFAULT_FONT_SIZE;
	const fonts = (family: string) => {
		const names = new Set([family]);
		if (fallbackFont) names.add(fallbackFont);
		if (useBundledFonts) names.add(bundledFontFamily);
		return `(${[...names].map(options.fontExpression ?? quoted).join(', ')},)`;
	};
	const thickness =
		options.textDecorationThickness === undefined
			? undefined
			: points(options.textDecorationThickness);
	const strokeArgs = thickness === undefined ? '' : `(stroke: ${thickness}pt)`;
	const style = `#set text(font: ${fonts(font)}, size: ${fontSize}pt, top-edge: "ascender", bottom-edge: "descender"${lang ? `, ${typstLanguage(lang)}` : ''}${options.color ? `, fill: ${typstColor(options.color) ?? 'black'}` : ''})`;
	function runs(
		block: ParsedLineBlock,
		headingStyle?: ReturnType<typeof resolveHeadingStyle>,
	) {
		const baseSize = headingStyle?.fontSize ?? fontSize;
		let bundled = options.bundledBase && !fallbackFont;
		const body = autoLinkSegments(block.segments, options.autoLinkBehavior)
			.map(({ text, pageField, attributes: run, autoLink }) => {
				const style: string[] = [];
				const link = parseLink(run.link);
				const styledLink = link !== null && autoLink !== 'linkUnstyled';
				const decoration =
					options.linkStyle?.textDecorationLine ??
					(autoLink === 'link' ? 'underline' : undefined);
				const face = runStyle(
					run,
					headingStyle,
					styledLink ? decoration : undefined,
				);
				const family = resolveFont?.(face) ?? font;
				if (family !== font) {
					bundled = false;
					style.push(`font: ${fonts(family)}`);
				}
				if (face.fontWeight === 'bold') style.push('weight: "bold"');
				else if (headingStyle) style.push('weight: "regular"');
				if (face.fontStyle === 'italic') style.push('style: "italic"');
				const linkColor =
					options.linkStyle?.color ??
					(autoLink === 'link' ? '#1a0dab' : undefined);
				const color = typstColor(
					run.color ?? (styledLink ? linkColor : undefined),
				);
				if (color) style.push(`fill: ${color}`);
				const literal =
					pageField && pageField.field !== 'title'
						? `(${pageExpression(pageField)})`
						: quoted(text.replace(/\r/g, ''));
				const plain = style.length
					? `#text(${style.join(', ')}, ${literal})`
					: `#${literal}`;
				const content = face.strike ? `#strike${strokeArgs}[${plain}]` : plain;
				if (!face.underline) return withLink(content, link);
				if (family.toLowerCase() !== bundledFontFamily.toLowerCase()) {
					// Leave the offset automatic so Typst can use the custom font's metrics.
					return withLink(`#underline${strokeArgs}[${content}]`, link);
				}
				const stroke = thickness ?? baseSize * 0.05;
				const offset = baseSize * 0.05 + stroke / 2;
				return withLink(
					`#underline(stroke: ${stroke}pt, offset: ${offset}pt)[${content}]`,
					link,
				);
			})
			.join('');
		return { body, bundled };
	}
	function wrap(body: string) {
		const align =
			options.textAlign === 'center' || options.textAlign === 'right'
				? options.textAlign
				: 'left';
		const paragraph = typstParagraphs(
			body,
			justify,
			options.lineHeight,
			options.bundledBase,
		);
		return `${style}\n#set align(${align})\n${paragraph}`;
	}
	return { fontSize, runs, wrap };
}

export function deltaSource(
	blocks: ReturnType<typeof parseDeltaBlocks>,
	options: ParagraphOptions,
	image: (block: ParsedImageBlock) => string,
	outerMargins = false,
	resolveFont?: (face: FontFaceOptions) => string,
	sublist?: (child: OrderedList | UnorderedList) => string,
	bundledWidth?: number,
): string {
	const { fontSize, runs, wrap } = paragraphStyle(options, resolveFont);
	const listStyles = blocks.some(
		(block) => block.type !== 'image' && block.attributes.list,
	)
		? ([
				['list', options.unorderedList],
				['enum', options.orderedList],
			] as const)
		: [];
	// Native nested lists start at the parent body's edge, past its marker track.
	const nestedRules = listStyles
		.flatMap(([kind, settings]) =>
			settings?.paddingLeft === undefined
				? [`set ${kind}(indent: ${Math.max(0, 18 - fontSize)}pt);`]
				: [],
		)
		.join(' ');
	const out = [
		'#set text(costs: (widow: 0%, orphan: 0%))',
		'#set par(spacing: 0pt)',
		...listStyles.map(
			([kind, settings]) =>
				`#set ${kind}(indent: ${points(settings?.paddingLeft ?? 0)}pt, spacing: ${points(settings?.gap ?? 0)}pt)`,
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
	// Emit a single weak gap: it drops at page start without collapsing consecutive blank lines.
	const gap = (size: number) => {
		const distance = size + blankLines * fontSize * options.lineHeight;
		if (distance) out.push(`#v(${distance}pt, weak: true)`);
		blankLines = 0;
	};
	for (const block of blocks) {
		const { attributes } = block;
		if (block.type === 'image') {
			if (listDepth >= 0) out.push('');
			gap(trailingMargin);
			trailingMargin = 0;
			out.push(image(block), '');
			seenContent = true;
			listDepth = -1;
			continue;
		}
		const heading = deltaHeadingLevel(
			attributes.header,
			options.headingStartLevel,
		);
		const isList =
			attributes.list === 'ordered' || attributes.list === 'bullet';
		const headingStyle =
			heading && !isList
				? resolveHeadingStyle(heading, fontSize, options.headings?.[heading])
				: undefined;
		const { body: content, bundled } = runs(block, headingStyle);
		const body = block.pageLabel
			? pageLabelSource(`[${content}]`, bundledWidth)
			: block.segments.some((run) => run.pageField)
				? `#context [${content}]`
				: content;

		// Two em safely bounds the advance of bundled Latin letters.
		const text = block.segments.map((segment) => segment.text).join('');
		const fits = (budget: number) =>
			bundled &&
			/^[ -~À-ÿ]+$/.test(text) &&
			text.split(' ').every((word) => word.length <= budget);
		if (isList) {
			gap(trailingMargin);
			trailingMargin = 0;
			const indent =
				attributes.indent !== undefined &&
				Number.isSafeInteger(attributes.indent)
					? Math.max(0, attributes.indent)
					: 0;
			listDepth = Math.min(indent, listDepth + 1);
			const children =
				sublist && block.sublists
					? block.sublists.map(({ list }) => sublist(list)).join('')
					: '';
			const ordered = attributes.list === 'ordered';
			const padding = points(
				(ordered ? options.orderedList : options.unorderedList)?.paddingLeft ??
					0,
			);
			// Reserve the longest possible number, its period and the marker gap.
			const budget =
				((bundledWidth ?? 0) - padding) / (2 * fontSize) -
				String(blocks.length).length -
				2;
			const item =
				!listDepth && fits(budget)
					? body
					: `#pdf-lib-wrap[${body || '#text("")'}]`;
			out.push(
				`${'  '.repeat(listDepth)}${ordered ? '+' : '-'} ${item}${children}`,
			);
			seenContent = true;
			continue;
		}
		if (listDepth >= 0) out.push('');
		listDepth = -1;
		if (!body) {
			if (seenContent || !outerMargins) blankLines++;
			continue;
		}
		const needsWrap =
			!block.pageLabel &&
			!block.segments.some((run) => run.pageField) &&
			!fits((bundledWidth ?? 0) / (2 * (headingStyle?.fontSize ?? fontSize)));
		const wrapped = needsWrap ? `#pdf-lib-wrap[${body}]` : body;
		if (headingStyle) {
			const { fontSize: size, marginTop, marginBottom } = headingStyle;
			gap(
				Math.max(trailingMargin, outerMargins && !seenContent ? 0 : marginTop),
			);
			trailingMargin = marginBottom;
			// Heading sizes differ from the surrounding paragraph's font box.
			const title = typstParagraphs(
				wrapped,
				options.textAlign === 'justify',
				options.lineHeight,
				options.bundledBase,
			);
			const label = block.id ? `#${targetLabel(block.id)}` : '';
			out.push(
				`#[#show heading: set block(above: 0pt, below: 0pt)\n#heading(level: ${heading})[#text(size: ${size}pt)[${title}]]${label}]`,
				'',
			);
		} else {
			const top =
				outerMargins && !seenContent
					? 0
					: points(options.paragraph?.marginTop ?? 0);
			gap(Math.max(trailingMargin, top));
			trailingMargin = points(options.paragraph?.marginBottom ?? 0);
			out.push(needsWrap ? wrapped : `#par[${body}]`, '');
		}
		seenContent = true;
	}
	if (!outerMargins) gap(trailingMargin);
	if (out.some((line) => line.includes('#pdf-lib-wrap[')))
		out.unshift(wrapRule);
	return wrap(out.join('\n'));
}
