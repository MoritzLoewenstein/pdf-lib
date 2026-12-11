import { basicLayoutCase } from './basic-layout.ts';
import { deltaNodeCase } from './delta-node.ts';
import { imageAutoSizeCase } from './image-auto-size.ts';
import { imageMaxFitCase } from './image-max-fit.ts';
import { paginatedReportCase } from './paginated-report.ts';
import { testEverythingCase } from './test-everything.ts';
import { textOrientationCase } from './text-orientation.ts';
import type { PdfTestCase } from './types.ts';

export const pdfTestCases: PdfTestCase[] = [
	basicLayoutCase,
	deltaNodeCase,
	imageAutoSizeCase,
	imageMaxFitCase,
	paginatedReportCase,
	testEverythingCase,
	textOrientationCase,
];
