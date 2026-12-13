import type { jsPDF } from 'jspdf';
import { LayoutFitError } from '../shared/layout-diagnostics.ts';
import type { Renderer } from './Renderer.ts';

interface Target {
	pageNumber: number;
	yFromBottom: number;
}

export class Navigation {
	#targets = new Map<string, Target>();
	#pending: {
		page: number;
		id: string;
		draw: (target: Target, outputHeight: number) => void;
	}[] = [];

	clear() {
		this.#targets.clear();
		this.#pending.length = 0;
	}

	mark(doc: jsPDF, id: string, y: number) {
		// All fragments of a split node share its ID.
		if (!this.#targets.has(id))
			this.#targets.set(id, {
				pageNumber: doc.getCurrentPageInfo().pageNumber,
				yFromBottom: doc.internal.pageSize.height - y,
			});
	}

	defer(
		doc: jsPDF,
		id: string,
		draw: (target: Target, outputHeight: number) => void,
	) {
		this.#pending.push({ page: doc.getCurrentPageInfo().pageNumber, id, draw });
	}

	finish(doc: jsPDF) {
		if (!this.#pending.length) return;
		const current = doc.getCurrentPageInfo().pageNumber;
		const outputHeight = doc.internal.pageSize.height;
		try {
			for (const { page, id, draw } of this.#pending) {
				const target = this.#targets.get(id);
				if (!target)
					throw new LayoutFitError(
						`Unknown reference: #${id}`,
						'invalid-reference',
					);
				doc.setPage(page);
				draw(target, outputHeight);
			}
		} finally {
			doc.setPage(current);
			this.clear();
		}
	}
}

export function addLink(
	{ doc, navigation }: Renderer,
	href: string,
	x: number,
	y: number,
	width: number,
	height: number,
) {
	if (!href.startsWith('#')) {
		doc.link(x, y, width, height, { url: href });
		return;
	}
	navigation.defer(doc, href.slice(1), (target, outputHeight) => {
		// jsPDF converts XYZ top using the active page at output(), not the
		// destination page. Compensate when pages have different heights.
		doc.link(x, y, width, height, {
			pageNumber: target.pageNumber,
			top: outputHeight - target.yFromBottom,
		});
	});
}
