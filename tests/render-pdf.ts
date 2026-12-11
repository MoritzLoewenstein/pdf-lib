import type { RenderResult } from '../shared/layout-diagnostics.ts';

export async function renderPdf(renderer: {
	toArrayBuffer(): Promise<RenderResult>;
}) {
	const { pdf, diagnostics } = await renderer.toArrayBuffer();
	if (!pdf) throw new Error(JSON.stringify(diagnostics.errors));
	return pdf;
}
