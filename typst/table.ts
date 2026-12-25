import { type Grid, Table } from '../shared/nodes.ts';
import type { GridTracks } from '../shared/table.ts';
import { Node } from './nodes.ts';

export class GridBase extends Node {
	readonly tracks: GridTracks;
	readonly contents: boolean;
	readonly table: boolean;
	readonly #children: Node[];

	constructor(
		grid: Grid,
		tracks: GridTracks,
		children: Node[],
		contents: boolean,
	) {
		const { settings } = grid;
		const { top, right, bottom, left } = tracks.padding;
		super({
			...tracks.background,
			id: settings.id,
			href: settings.href,
			marginTop: settings.marginTop,
			marginBottom: settings.marginBottom,
			paddingTop: top,
			paddingRight: right,
			paddingBottom: bottom,
			paddingLeft: left,
		});
		this.tracks = tracks;
		this.contents = contents;
		this.table = grid instanceof Table;
		this.#children = children;
		for (const child of children) child.setParent(this);
	}
	get layoutChildren() {
		return this.#children;
	}
	get splittable() {
		return true;
	}
}
