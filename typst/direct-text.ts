import { pageLabel } from '../shared/contents.ts';
import {
	autoLinkSegments,
	deltaHeadingLevel,
	type ParsedLineBlock,
	runStyle,
} from '../shared/delta.ts';
import { bundledFontFamily } from '../shared/font-preset.ts';
import { headingStyle, textEdges } from '../shared/headings.ts';
import { points } from '../shared/length.ts';
import { richTextSettings } from '../shared/node-settings.ts';
import { pageDigits, type Reference } from '../shared/reference.ts';
import {
	nestedListSettings,
	paragraphBlock,
	type RichText,
} from '../shared/rich-text.ts';
import { isEmptyCell } from '../shared/table.ts';
import { parseLink } from '../shared/util.ts';
import { rgba } from './direct.ts';
import type { TypstDocument } from './document.ts';
import { type RichTextFlow, Text } from './nodes.ts';

// The shared document builder resolves titles (including forward references)
// into literal text. Only the numeric fields depend on Typst's pagination.
function pageField(part?: Reference) {
	if (!part || part.field === 'title') return;
	return part.field === 'totalPages'
		? { total: true }
		: { target: part.href?.slice(1), digits: pageDigits(part) };
}

function fonts(renderer: TypstDocument, family: string, fallback?: string) {
	return {
		family,
		custom: !renderer.isBundledFont(family),
		fallback: fallback && renderer.fontFamily(fallback),
		bundled: renderer.useBundledFonts,
	};
}

function inlineRuns(
	block: ParsedLineBlock,
	s: ReturnType<typeof richTextSettings>,
	renderer: TypstDocument,
	baseFamily: string,
	heading?: ReturnType<typeof headingStyle>,
	warnings?: Text['warnings'],
) {
	const runs = [];
	for (const {
		text,
		attributes,
		pageField: field,
		autoLink,
	} of autoLinkSegments(
		block.segments,
		s.autoLinkBehavior ?? renderer.autoLinkBehavior,
	)) {
		const href = parseLink(attributes.link);
		const link = href && autoLink !== 'linkUnstyled' ? s.linkStyle : undefined;
		const face = runStyle(attributes, heading, link?.textDecorationLine);
		const family = renderer.fontFamily(s.fontFamily, face, warnings);
		const color = attributes.color ?? link?.color;
		runs.push({
			text: text.replaceAll('\r', ''),
			page: pageField(field),
			family: family === baseFamily ? undefined : family,
			autoOffset:
				(face.underline &&
					family.toLowerCase() !== bundledFontFamily.toLowerCase()) ||
				undefined,
			bold: face.fontWeight === 'bold',
			italic: face.fontStyle === 'italic',
			underline: face.underline || undefined,
			strike: face.strike || undefined,
			color: color == null ? undefined : rgba(color),
			href: href ?? undefined,
		});
	}
	return runs;
}

// Source Sans 3 upright and italic faces have identical vertical metrics.
function bundledLeading(
	edges: ReturnType<typeof textEdges>,
	bold: boolean,
	factor: number,
) {
	if (!edges) return 0;
	const heights = {
		ascender: 1.024,
		'cap-height': 0.66,
		'x-height': bold ? 0.496 : 0.485,
	};
	const top = edges.top ? heights[edges.top] : factor / 2 + 0.312;
	const bottom = edges.bottom
		? edges.bottom === 'baseline'
			? 0
			: -0.4
		: 0.312 - factor / 2;
	return factor - (top - bottom);
}

export function directCellText(content: RichText, renderer: TypstDocument) {
	const s = richTextSettings({});
	const family = renderer.fontFamily();
	const runs = isEmptyCell(content)
		? []
		: inlineRuns(paragraphBlock(content), s, renderer, family);
	return {
		...fonts(renderer, family),
		factor: renderer.lineHeight,
		align: s.textAlign,
		color: rgba(s.color),
		paragraphs: runs.length
			? [{ size: renderer.fontSize, runs, inline: true }]
			: [],
	};
}

// The bundled paragraph needs only text, size, line height and weight on the wire.
export function compactLabel(node: Text) {
	const s = node.settings;
	if (
		!s.id &&
		!s.pageParts &&
		!s.linkFactory &&
		s.color === '#000000' &&
		s.textAlign === 'left' &&
		s.textBoxTrim === 'none' &&
		s.fontStyle !== 'italic' &&
		s.lineClamp === undefined &&
		s.whiteSpace !== 'nowrap' &&
		!s.letterSpacing &&
		s.textOverflow === undefined &&
		!s.lang &&
		!s.headingLevel &&
		!s.href &&
		s.writingMode === 'horizontal-tb' &&
		!Object.values(node.insets).some(Boolean) &&
		node.text.trim() &&
		!/[\r\n]/.test(node.text) &&
		node.renderer.isBundledFont(
			node.renderer.fontFamily(s.fontFamily, s, node.warnings),
		)
	)
		return node.text;
}

export function directText(
	node: Text | RichTextFlow,
	renderer: TypstDocument,
	images: object[],
) {
	const {
		fontSize = renderer.fontSize,
		lineHeight = renderer.lineHeight,
		lang,
		textAlign,
		color,
	} = node.settings;
	const base = {
		factor: lineHeight,
		align: textAlign,
		color: rgba(color),
		lang: lang ? new Intl.Locale(lang.trim()).baseName : undefined,
	};
	if (node instanceof Text) {
		const s = node.settings;
		const text = node.text.replaceAll('\r\n', '\n');
		const linkCheck = s.writingMode === 'sideways-lr' ? 'vertical' : 'link';
		const family = renderer.fontFamily(s.fontFamily, s, node.warnings);
		const face = {
			bold: s.fontWeight === 'bold',
			italic: s.fontStyle === 'italic',
		};
		const parts = s.pageParts?.map((part) => ({
			...face,
			text: part.text.replaceAll('\r\n', '\n'),
			href: part.href,
			page: pageField(part.pageField),
		}));
		let runs = parts ?? [
			{
				...face,
				text,
				page:
					s.linkFactory === pageLabel
						? { target: s.href?.slice(1), digits: 1 }
						: undefined,
			},
		];
		const edges = textEdges(s);
		// Keep one annotation per title unless the complete reference wraps.
		let wrapped: typeof parts;
		if (
			edges &&
			parts?.some((run) => run.href && !run.page && /[ \t\n]/.test(run.text))
		) {
			const words = parts.flatMap((run) => {
				if (!run.href || run.page) return [run];
				return (run.text.match(/[^ \t\n]+|[ \t]+|\n/g) ?? []).map((text) => ({
					...run,
					text,
					href: text.trim() ? run.href : undefined,
				}));
			});
			if (parts.some((run) => run.text.includes('\n'))) runs = words;
			else wrapped = words;
		}
		const paragraph = {
			size: fontSize,
			heading: s.headingLevel,
			inline:
				s.headingLevel &&
				!s.lineClamp &&
				!s.textOverflow &&
				!s.letterSpacing &&
				s.whiteSpace !== 'nowrap'
					? true
					: undefined,
			runs,
			wrapped,
			check:
				s.linkFactory === pageLabel
					? linkCheck
					: s.pageParts && !s.wrapReferences
						? 'page'
						: undefined,
		};
		return {
			...base,
			...fonts(renderer, family),
			...edges,
			anchor: s.headingLevel ? undefined : (s.id ?? undefined),
			leading: fontSize * bundledLeading(edges, face.bold, lineHeight),
			tracking: s.letterSpacing,
			paragraphs:
				fontSize !== 0 && (text || s.linkFactory || s.pageParts)
					? [paragraph]
					: [],
		};
	}

	const s = node.settings;
	const family = renderer.fontFamily(s.fontFamily);
	const paragraphs: object[] = [];
	type Item = { runs: ReturnType<typeof inlineRuns>; children: object[] };
	type List = {
		ordered: boolean;
		indent: number;
		spacing: number;
		items: Item[];
	};
	const stack: List[] = [];
	function item(
		block: ParsedLineBlock,
		settings: ReturnType<typeof richTextSettings>,
		baseFamily: string,
	): Item {
		const runs = inlineRuns(
			block,
			settings,
			renderer,
			baseFamily,
			undefined,
			node.warnings,
		);
		const children: object[] = [];
		for (const { list } of block.sublists ?? []) {
			if (!list.blocks.length) continue;
			const nested = richTextSettings(
				nestedListSettings(settings, list.settings),
			);
			const ordered = list.blocks[0].attributes.list === 'ordered';
			const defaults = renderer[ordered ? 'orderedList' : 'unorderedList'];
			const indent = points(
				nested.paddingLeft ??
					defaults?.paddingLeft ??
					Math.max(0, 18 - points(settings.fontSize ?? renderer.fontSize)),
			);
			const spacing = points(nested.gap ?? defaults?.gap ?? 0);
			const name = renderer.fontFamily(nested.fontFamily);
			const items = list.blocks.map((child) => item(child, nested, name));
			children.push({
				...fonts(renderer, name),
				rich: true,
				factor: nested.lineHeight ?? renderer.lineHeight,
				align: nested.textAlign,
				color: rgba(nested.color),
				lang: nested.lang
					? new Intl.Locale(nested.lang.trim()).baseName
					: undefined,
				thickness:
					nested.textDecorationThickness === undefined
						? undefined
						: points(nested.textDecorationThickness),
				paragraphs: [
					{
						size: points(nested.fontSize ?? renderer.fontSize),
						list: { ordered, indent, spacing, items },
					},
				],
			});
		}
		return { runs, children };
	}
	let trailing = 0;
	let blanks = 0;
	let imageIndex = 0;
	for (const block of node.blocks) {
		if (block.type === 'image') {
			paragraphs.push({
				size: fontSize,
				gap: paragraphs.length ? trailing + blanks * fontSize * lineHeight : 0,
				node: images[imageIndex++],
				padding: [
					points(s.image?.marginLeft ?? 0),
					points(s.image?.marginTop ?? 4),
					points(s.image?.marginRight ?? 0),
					points(s.image?.marginBottom ?? 1),
				],
			});
			stack.length = trailing = blanks = 0;
			continue;
		}
		const { list, indent } = block.attributes;
		if (list === 'ordered' || list === 'bullet') {
			const ordered = list === 'ordered';
			const key = ordered ? 'orderedList' : 'unorderedList';
			// Quill indents may skip levels; attach them to the last actual item.
			const depth = Math.min(
				stack.length,
				indent && Number.isSafeInteger(indent) ? Math.max(0, indent) : 0,
			);
			stack.length = Math.min(stack.length, depth + 1);
			if (stack[depth]?.ordered !== ordered) {
				const padding = s[key]?.paddingLeft ?? renderer[key]?.paddingLeft;
				const next: List = {
					ordered,
					indent: points(padding ?? (depth ? Math.max(0, 18 - fontSize) : 0)),
					spacing: points(s.gap ?? s[key]?.gap ?? renderer[key]?.gap ?? 0),
					items: [],
				};
				stack[depth] = next;
				if (depth) {
					stack[depth - 1].items.at(-1)?.children.push({
						...base,
						...fonts(renderer, family, s.fallbackFont),
						rich: true,
						thickness: s.textDecorationThickness,
						paragraphs: [{ size: fontSize, list: next }],
					});
				} else {
					paragraphs.push({
						size: fontSize,
						gap: paragraphs.length
							? trailing + blanks * fontSize * lineHeight
							: 0,
						list: next,
					});
				}
			}
			stack[depth].items.push(item(block, s, family));
			trailing = blanks = 0;
			continue;
		}
		stack.length = 0;
		if (!block.segments.length) {
			blanks++;
			continue;
		}
		const heading = deltaHeadingLevel(
			block.attributes.header,
			s.headingStartLevel,
		);
		const style =
			heading &&
			headingStyle(heading, fontSize, {
				...renderer.headings?.[heading],
				...s.headings?.[heading],
			});
		const runs = inlineRuns(block, s, renderer, family, style, node.warnings);
		const wrap = !heading && !block.pageLabel && !runs.some((run) => run.page);
		// RichTextFlow already carries the first and last margins outside the block.
		const margins = style ?? s.paragraph;
		const gap: number = paragraphs.length
			? Math.max(trailing, points(margins?.marginTop ?? 0)) +
				blanks * fontSize * lineHeight
			: 0;
		paragraphs.push({
			size: style?.fontSize ?? fontSize,
			heading,
			inline: heading ? true : undefined,
			id: block.id,
			check: block.pageLabel ? 'page' : undefined,
			wrap,
			gap,
			runs,
		});
		trailing = points(margins?.marginBottom ?? 0);
		blanks = 0;
	}
	return {
		...base,
		...fonts(renderer, family, s.fallbackFont),
		rich: true,
		thickness: s.textDecorationThickness,
		paragraphs,
	};
}
