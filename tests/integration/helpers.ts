import { getDocument, OPS, Util } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { it } from 'vitest';
import * as jspdf from '../../jspdf.ts';
import type { PdfTestEngine } from '../../playground/cases/types.ts';
import * as typst from '../../typst.ts';

export async function pagePixels(
	pdf: Awaited<ReturnType<typeof getDocument>['promise']>,
	pageNumber: number,
) {
	const factory = pdf.canvasFactory as {
		create(
			width: number,
			height: number,
		): {
			canvas: HTMLCanvasElement;
			context: CanvasRenderingContext2D;
		};
	};
	const page = await pdf.getPage(pageNumber);
	const viewport = page.getViewport({ scale: 1 });
	const { canvas, context } = factory.create(
		Math.ceil(viewport.width),
		Math.ceil(viewport.height),
	);
	await page.render({ canvas, viewport }).promise;
	return (x: number, y: number) => [
		...context.getImageData(x, y, 1, 1).data.slice(0, 3),
	];
}

export function openPdf(data: Uint8Array) {
	return getDocument({
		data,
		standardFontDataUrl: new URL(
			'../../node_modules/pdfjs-dist/standard_fonts/',
			import.meta.url,
		).pathname,
	});
}

export async function firstPage(data: Uint8Array) {
	const task = openPdf(data);
	try {
		const page = await (await task.promise).getPage(1);
		const { items } = await page.getTextContent();
		const text = items.flatMap((item) =>
			'str' in item && item.str.trim() ? [item.str.trim()] : [],
		);
		const annotations = await page.getAnnotations();
		const operations = await page.getOperatorList();
		return {
			text,
			annotations,
			links: annotations.map((annotation) => annotation.url),
			operations,
			items: items.filter((item) => 'str' in item),
			structure: await page.getStructTree(),
		};
	} finally {
		await task.destroy();
	}
}

export function testEngines(
	title: string,
	run: (entry: { name: string; engine: PdfTestEngine }) => Promise<void>,
) {
	it(title.replace('$name', 'jsPDF'), () =>
		run({ name: 'jsPDF', engine: jspdf }),
	);
	it(title.replace('$name', 'Typst'), () =>
		run({ name: 'Typst', engine: typst }),
	);
}

export function pdfStrokes({
	fnArray,
	argsArray,
}: Awaited<ReturnType<typeof firstPage>>['operations']) {
	let state = { matrix: [1, 0, 0, 1, 0, 0], thickness: 1, color: '' };
	const stack: (typeof state)[] = [];
	return fnArray.flatMap((op, i) => {
		const args = argsArray[i];
		if (op === OPS.save) stack.push({ ...state });
		else if (op === OPS.restore) state = stack.pop() ?? state;
		else if (op === OPS.transform)
			state.matrix = Util.transform(state.matrix, args);
		else if (op === OPS.setLineWidth) state.thickness = args[0];
		else if (op === OPS.setStrokeRGBColor) state.color = args[0];
		else if (op === OPS.constructPath && args[0] === OPS.stroke) {
			const bounds = [Infinity, Infinity, -Infinity, -Infinity];
			Util.axialAlignedBoundingBox(args[2], state.matrix, bounds);
			return [{ ...state, bounds, top: bounds[3] + state.thickness / 2 }];
		}
		return [];
	});
}

export function pdfFills({
	fnArray,
	argsArray,
}: Awaited<ReturnType<typeof firstPage>>['operations']) {
	let state = { matrix: [1, 0, 0, 1, 0, 0], color: '#000000' };
	const stack: (typeof state)[] = [];
	return fnArray.flatMap((op, i) => {
		const args = argsArray[i];
		if (op === OPS.save) stack.push({ ...state });
		else if (op === OPS.restore) state = stack.pop() ?? state;
		else if (op === OPS.transform)
			state.matrix = Util.transform(state.matrix, args);
		else if (op === OPS.setFillRGBColor) state.color = args[0];
		else if (op === OPS.constructPath && args[0] === OPS.fill) {
			const bounds = [Infinity, Infinity, -Infinity, -Infinity];
			Util.axialAlignedBoundingBox(args[2], state.matrix, bounds);
			return [{ color: state.color, bounds }];
		}
		return [];
	});
}
