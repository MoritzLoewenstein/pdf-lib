import { basicLayoutCase } from './basic-layout.ts';
import { deltaNodeCase } from './delta-node.ts';
import { imageAutoSizeCase } from './image-auto-size.ts';
import { imageMaxFitCase } from './image-max-fit.ts';
import { lineHeightCase } from './line-height.ts';
import { lowWaterCase } from './low-water.ts';
import { paginatedReportCase } from './paginated-report.ts';
import { testEverythingCase } from './test-everything.ts';
import { textOrientationCase } from './text-orientation.ts';
import type { PdfTestCase } from './types.ts';
import { typographyCase } from './typography.ts';

export const exampleOptions = { margin: 24, lang: 'en' };

export const pdfTestCases: PdfTestCase[] = [
	basicLayoutCase,
	deltaNodeCase,
	imageAutoSizeCase,
	imageMaxFitCase,
	lineHeightCase,
	lowWaterCase,
	paginatedReportCase,
	testEverythingCase,
	textOrientationCase,
	typographyCase,
];
