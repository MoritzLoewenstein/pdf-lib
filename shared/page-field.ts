import type { PageRenderContext } from './renderer.ts';

export const pageOverflow = 'Page counter does not fit the reserved width.';

export interface PageNumberOptions {
	/** Minimum digits, including leading zeros. Defaults to the length of the total page count. */
	minDigits?: number;
}

export interface PageField extends PageNumberOptions {
	readonly field: 'pageNumber' | 'totalPages';
}

export type TextContent = string | readonly (string | PageField)[];

export function pageDigits({ minDigits }: PageNumberOptions) {
	if (
		minDigits !== undefined &&
		(!Number.isInteger(minDigits) || minDigits < 1 || minDigits > 21)
	)
		throw new RangeError('minDigits must be an integer from 1 to 21.');
	return minDigits;
}

export function formatPage(part: string | PageField, page: PageRenderContext) {
	if (typeof part === 'string') return part;
	const total = String(page.totalPages);
	return part.field === 'totalPages'
		? total
		: String(page.pageNumber).padStart(pageDigits(part) ?? total.length, '0');
}
