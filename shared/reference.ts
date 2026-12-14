import type { PageRenderContext } from './renderer.ts';

export const pageOverflow = 'Page counter does not fit the reserved width.';

export interface PageNumberOptions {
	/** Minimum digits, including leading zeros. Defaults to the length of the total page count. */
	minDigits?: number;
}

export type Reference =
	| ({
			readonly field: 'pageNumber';
			readonly href?: `#${string}`;
			readonly role?: 'link';
	  } & PageNumberOptions)
	| { readonly field: 'totalPages' }
	| {
			readonly field: 'title';
			readonly href: `#${string}`;
			readonly role?: 'link';
	  };

function fragment(href: `#${string}`) {
	if (!/^#\S+$/.test(href))
		throw new TypeError('A reference requires a fragment href.');
	return href;
}

function pageNumber(options: PageNumberOptions) {
	const minDigits = pageDigits(options);
	return {
		field: 'pageNumber' as const,
		...(minDigits !== undefined && { minDigits }),
	};
}

function page(options?: PageNumberOptions): Reference;
function page(href: `#${string}`, options?: PageNumberOptions): Reference;
function page(
	first: `#${string}` | PageNumberOptions = {},
	options: PageNumberOptions = {},
): Reference {
	return typeof first === 'string'
		? { ...pageNumber(options), href: fragment(first) }
		: pageNumber(first);
}

export const Ref = {
	page,
	pageLink(href: `#${string}`, options: PageNumberOptions = {}): Reference {
		return { ...pageNumber(options), href: fragment(href), role: 'link' };
	},
	pages(): Reference {
		return { field: 'totalPages' };
	},
	title(href: `#${string}`): Reference {
		return { field: 'title', href: fragment(href) };
	},
	titleLink(href: `#${string}`): Reference {
		return { field: 'title', href: fragment(href), role: 'link' };
	},
};

export interface ReferencePart {
	text: string;
	href?: `#${string}`;
	pageField?: Exclude<Reference, { field: 'title' }>;
}

export type TextContent = string | Reference | readonly (string | Reference)[];

export function pageDigits({ minDigits }: PageNumberOptions) {
	if (
		minDigits !== undefined &&
		(!Number.isInteger(minDigits) || minDigits < 1 || minDigits > 21)
	)
		throw new RangeError('minDigits must be an integer from 1 to 21.');
	return minDigits;
}

export function formatPage(
	part: Exclude<Reference, { field: 'title' }>,
	page: PageRenderContext,
) {
	const total = String(page.totalPages);
	return part.field === 'totalPages'
		? total
		: String(page.pageNumber).padStart(pageDigits(part) ?? total.length, '0');
}
