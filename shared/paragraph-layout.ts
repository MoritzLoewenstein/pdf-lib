import type { Run } from 'fast-justify';
import { LayoutFitError } from './layout-diagnostics.ts';

const hyphenationPatterns = new Map([
	['ca', () => import('hyphen/ca/index.js')],
	['da', () => import('hyphen/da/index.js')],
	['de', () => import('hyphen/de/index.js')],
	['de-1901', () => import('hyphen/de-1901/index.js')],
	['de-ch-1901', () => import('hyphen/de-ch-1901/index.js')],
	['en', () => import('hyphen/en/index.js')],
	['en-gb', () => import('hyphen/en-gb/index.js')],
	['es', () => import('hyphen/es/index.js')],
	['fi', () => import('hyphen/fi/index.js')],
	['fr', () => import('hyphen/fr/index.js')],
	['gl', () => import('hyphen/gl/index.js')],
	['it', () => import('hyphen/it/index.js')],
	['nl', () => import('hyphen/nl/index.js')],
	['pl', () => import('hyphen/pl/index.js')],
	['pt', () => import('hyphen/pt/index.js')],
	['sv', () => import('hyphen/sv/index.js')],
]);

export async function loadHyphenation(language?: string) {
	if (!language) return;
	const locale = new Intl.Locale(language.trim());
	const base = locale.language;
	const region = locale.region?.toLowerCase();
	const variant = locale.baseName.endsWith('-1901') ? '-1901' : '';
	const loadPatterns =
		(region
			? hyphenationPatterns.get(`${base}-${region}${variant}`)
			: undefined) ??
		(variant ? hyphenationPatterns.get(`${base}${variant}`) : undefined) ??
		hyphenationPatterns.get(base);
	const patterns = await loadPatterns?.();
	return patterns
		? (word: string): string[] =>
				patterns.default.hyphenateSync(word).split('\u00ad')
		: undefined;
}

/** Greedy line breaks as source ranges, so formatting boundaries never split words. */
export function wrapHyphenatedText(
	text: string,
	width: number,
	measure: (start: number, end: number, hyphenated: boolean) => number,
	hyphenate: NonNullable<Awaited<ReturnType<typeof loadHyphenation>>>,
	cellOverflow?: string,
) {
	const lines: { start: number; end: number; hyphenated: boolean }[] = [];
	let start = 0;
	let end = 0;
	const push = (limit: number, hyphenated = false) => {
		lines.push({ start, end: limit, hyphenated });
		start = end = limit;
	};
	for (const match of text.matchAll(/[\S\u00a0\u2007\u202f]+|^\s+$/gu)) {
		const word = match[0];
		const wordEnd = match.index + word.length;
		let offset = match.index;
		let position = match.index;
		const points = /[\u00a0\u00ad\u2007\u202f]/u.test(word)
			? []
			: hyphenate(word)
					.slice(0, -1)
					.map((part) => (position += part.length));
		while (offset < wordEnd) {
			if (measure(start, wordEnd, false) <= width) {
				end = wordEnd;
				break;
			}
			let split = 0;
			for (const point of points) {
				if (point > offset && measure(start, point, true) <= width)
					split = point;
			}
			if (split) {
				push(split, true);
				offset = split;
				continue;
			}
			if (end > start) {
				push(end);
				start = end = offset;
				continue;
			}
			if (cellOverflow)
				throw new LayoutFitError(cellOverflow, 'horizontal-overflow');
			// Retain emergency wrapping for words with no fitting dictionary break.
			const graphemes = new Intl.Segmenter(undefined, {
				granularity: 'grapheme',
			}).segment(text.slice(start, wordEnd));
			for (const part of graphemes) {
				const limit = start + part.index + part.segment.length;
				if (split && measure(start, limit, false) > width) break;
				split = limit;
			}
			if (split < wordEnd) push(split);
			else end = wordEnd;
			offset = split;
		}
	}
	if (end > start || !lines.length) {
		if (measure(start, text.length, false) <= width) end = text.length;
		push(end);
	}
	return lines;
}

export async function loadParagraphLayout(
	hyphenate: Awaited<ReturnType<typeof loadHyphenation>>,
) {
	const { addHyphenation, breakLines, defaultOptions, getLineText, prepare } =
		await import('fast-justify');

	return {
		getLineText,
		layout<Style>(
			input: string | readonly Run<Style>[],
			width: number,
			measure: (text: string, style: Style | undefined) => number,
		) {
			const prepared = prepare(input, measure);
			const paragraph = hyphenate
				? addHyphenation(prepared, hyphenate, measure)
				: prepared;
			// One spacing adjustment applies to every gap, including narrower styled gaps.
			const { space, spaceDeltas } = paragraph;
			let smallestSpace = space;
			if (spaceDeltas) {
				for (let index = 1; index < spaceDeltas.length; index++) {
					const gap = space + (spaceDeltas[index] - spaceDeltas[index - 1]);
					smallestSpace = Math.min(smallestSpace, gap);
				}
			}
			const { lines } = breakLines(paragraph, width, {
				shrink: defaultOptions.shrink * (smallestSpace / space),
				letterSpacing: 0,
				hangPunctuation: 0,
				hangQuotes: 0,
			});
			if (lines.length && lines.every((line) => line.residual >= -0.01)) {
				return { paragraph, lines };
			}
		},
	};
}
