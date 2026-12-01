import path from 'node:path';
import { getDocument, VerbosityLevel } from 'pdfjs-dist/legacy/build/pdf.mjs';

interface PageTextItemSnapshot {
	text: string;
	x: number;
	y: number;
	width: number;
	height: number;
}

interface PageSnapshot {
	pageNumber: number;
	width: number;
	height: number;
	items: PageTextItemSnapshot[];
}

export interface PdfSnapshot {
	pageCount: number;
	pages: PageSnapshot[];
}

function round(value: number): number {
	return Math.round(value * 10) / 10;
}

export async function extractPdfSnapshot(
	buffer: ArrayBuffer,
): Promise<PdfSnapshot> {
	const data = new Uint8Array(buffer);
	const standardFontDir = path.resolve(
		process.cwd(),
		'node_modules',
		'pdfjs-dist',
		'standard_fonts',
	);
	const standardFontDataUrl = `${standardFontDir}${path.sep}`;

	const loadingTask = getDocument({
		data,
		useWorkerFetch: false,
		standardFontDataUrl,
		verbosity: VerbosityLevel.ERRORS,
	});
	const document = await loadingTask.promise;
	const pages: PageSnapshot[] = [];

	for (let pageNumber = 1; pageNumber <= document.numPages; pageNumber++) {
		const page = await document.getPage(pageNumber);
		const viewport = page.getViewport({ scale: 1 });
		const textContent = await page.getTextContent();
		const items: PageTextItemSnapshot[] = [];

		for (const item of textContent.items) {
			if (!('str' in item)) continue;
			const transform = item.transform ?? [1, 0, 0, 1, 0, 0];
			items.push({
				text: item.str,
				x: round(transform[4] ?? 0),
				y: round(transform[5] ?? 0),
				width: round(item.width ?? 0),
				height: round(item.height ?? Math.abs(transform[3] ?? 0)),
			});
		}

		pages.push({
			pageNumber,
			width: round(viewport.width),
			height: round(viewport.height),
			items,
		});
	}

	await loadingTask.destroy();
	return {
		pageCount: pages.length,
		pages,
	};
}
