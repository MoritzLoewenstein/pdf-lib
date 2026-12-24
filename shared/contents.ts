import type { HeadingLevel } from './headings.ts';
import { LayoutFitError } from './layout-diagnostics.ts';
import { Grid, Node, Table, Text } from './nodes.ts';
import { Cell, type GridSettings } from './table.ts';
import type { TextSettings } from './types.ts';

export interface ContentsEntry {
	title: string;
	href: `#${string}`;
	level?: HeadingLevel;
}

export interface TableOfContentsSettings extends Partial<GridSettings> {
	/** Include headings through this level. Defaults to 6. */
	depth?: HeadingLevel;
}

export type TableOfContentsFactory = (context: {
	entries: readonly Readonly<Required<ContentsEntry>>[];
}) => (Grid & { settings: GridSettings & { headerRows?: never } }) | null;

export const referenceOverflow = 'Link text does not fit the reserved width.';
export const referenceVerticalOverflow =
	'Link text does not fit the reserved height.';

export interface LinkContext {
	href: `#${string}`;
	title?: string;
	/** Physical page of the destination, starting at 1. */
	pageNumber: number;
	totalPages: number;
}

export type LinkFactory = (context: LinkContext) => string;
export const pageLabel: LinkFactory = ({ pageNumber }) => String(pageNumber);

export class Link extends Text {
	constructor(text: string, settings: TextSettings & { href: string });
	constructor(
		text: LinkFactory,
		settings: TextSettings & { href: `#${string}` },
	);
	constructor(
		text: string | LinkFactory,
		settings: TextSettings & { href: string },
	) {
		if (typeof text === 'string') {
			super(text, settings);
			return;
		}
		const { href } = settings;
		if (!href.startsWith('#') || href.length === 1)
			throw new TypeError('A Link factory requires a fragment href.');
		// An intrinsic link gets its measurement text when placed in a document.
		super(
			settings.width === undefined || settings.width === 'fit-content'
				? ''
				: '0',
			{ ...settings, linkFactory: text },
		);
	}
}

function defaultContents(
	entries: readonly Required<ContentsEntry>[],
	options: Partial<GridSettings>,
) {
	const defaults: GridSettings['cell'] = { padding: 0 };
	return new Grid(
		entries.flatMap(({ title, level, href }) => [
			new Cell(
				new Text(title, {
					href,
					fontWeight: level === 1 ? 'bold' : 'normal',
					width: '100%',
					paddingLeft: (level - 1) * 12,
				}),
			),
			new Cell(
				new Link(pageLabel, { href, width: '100%', textAlign: 'right' }),
			),
		]),
		{
			gridTemplateColumns: ['1fr', 40],
			gap: [4, 6],
			...options,
			cell: {
				...defaults,
				...options.cell,
				borderWidth: options.cell?.borderWidth ?? 0,
			},
		},
	);
}

export class TableOfContents extends Node {
	declare readonly settings: Readonly<TableOfContentsSettings>;
	/** @internal */
	readonly entries?: readonly ContentsEntry[];
	readonly #factory?: TableOfContentsFactory;
	constructor(settings?: TableOfContentsSettings);
	constructor(factory: TableOfContentsFactory);
	constructor(
		entries: readonly ContentsEntry[],
		factory: TableOfContentsFactory,
	);
	constructor(
		entries: readonly ContentsEntry[],
		settings?: Partial<GridSettings>,
	);
	constructor(
		first:
			| TableOfContentsFactory
			| TableOfContentsSettings
			| readonly ContentsEntry[] = {},
		second: Partial<GridSettings> | TableOfContentsFactory = {},
	) {
		const layout = Array.isArray(first) ? second : first;
		super(
			typeof layout === 'function' ? {} : (layout as TableOfContentsSettings),
		);
		if (Array.isArray(first)) this.entries = first;
		if (typeof layout === 'function') this.#factory = layout;
	}
	/** @internal */
	content(source: readonly ContentsEntry[], native = false) {
		if (native && this.#factory)
			throw new TypeError(
				'Use TableOfContents settings instead of a factory in Direct.',
			);
		const { depth, id, ...options } = this.settings;
		const selected =
			!this.entries && depth !== undefined
				? source.filter(({ level = 1 }) => level <= depth)
				: source;
		const entries = selected.map(({ title, href, level = 1 }) => ({
			title,
			href,
			level,
		}));
		if (!entries.length) return;
		if (!this.#factory) return defaultContents(entries, options);
		const grid = this.#factory({ entries });
		if (grid === null) return;
		if (!(grid instanceof Grid) || grid instanceof Table)
			throw new LayoutFitError(
				'TableOfContents factories must return a Grid or null, not a data table.',
				'invalid-nesting',
			);
		return grid;
	}
}

export interface HeadingTarget {
	title: string;
	level: HeadingLevel;
	target: { id?: string | null };
}

/** Keep generated IDs on placements: the same heading can occur more than once. */
export class DocumentLinks {
	#ids = new Set<string>();
	readonly contents: ((
		entries: ContentsEntry[],
	) => (() => void) | undefined)[] = [];

	reserve(id: string) {
		if (!id || /\s/.test(id) || this.#ids.has(id))
			throw new LayoutFitError(
				`Invalid or duplicate document id: "${id}".`,
				'invalid-reference',
			);
		this.#ids.add(id);
	}

	populate(headings: HeadingTarget[], titles: Map<string, string>) {
		// A factory can introduce explicit IDs after seeing the provisional slugs.
		// Delay attaching its grid until all factories agree on the destinations.
		const bodyIds = new Set(this.#ids);
		let { entries, generated } = this.#assign(headings, titles);
		let grids = this.contents.map((fill) => fill(entries));
		if (Array.from(generated.keys()).some((id) => this.#ids.has(id))) {
			for (const [id, target] of generated) {
				titles.delete(id);
				delete target.id;
			}
			({ entries, generated } = this.#assign(headings, titles));
			this.#ids = bodyIds;
			for (const id of generated.keys()) this.reserve(id);
			grids = this.contents.map((fill) => fill(entries));
		}
		for (const attach of grids) attach?.();
	}

	#assign(headings: HeadingTarget[], titles: Map<string, string>) {
		const used = new Set(this.#ids);
		const next = new Map<string, number>();
		const generated = new Map<string, HeadingTarget['target']>();
		const entries = headings.map(({ title, level, target }): ContentsEntry => {
			if (!target.id) {
				const base =
					title
						.normalize('NFC')
						.toLowerCase()
						.replace(/[^\p{L}\p{M}\p{N}]+/gu, '-')
						.replace(/^-|-$/g, '') || 'heading';
				let n = next.get(base) ?? 1;
				let id = n === 1 ? base : `${base}-${n}`;
				while (used.has(id)) id = `${base}-${++n}`;
				next.set(base, n + 1);
				used.add(id);
				generated.set(id, target);
				target.id = id;
				titles.set(id, title);
			}
			return { title, level, href: `#${target.id}` };
		});
		return { entries, generated };
	}
}
