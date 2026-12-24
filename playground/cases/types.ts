import type * as jspdf from '#jspdf';

export interface PdfTestContext {
	now: Date;
	nowIso: string;
	deterministic: boolean;
	direct?: boolean;
}

export interface PdfTestCase {
	name: string;
	description: string;
	build(renderer: Renderer, context?: PdfTestContext): Promise<void> | void;
}

export type Renderer = jspdf.Renderer | import('#typst').Renderer;
export type PdfTestEngine =
	| typeof jspdf
	| typeof import('#typst')
	| typeof import('../../typst-direct.ts');
