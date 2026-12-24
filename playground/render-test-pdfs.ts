import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import * as jspdf from '#jspdf';
import * as typst from '#typst';
import * as direct from '../typst-direct.ts';
import { exampleOptions, pdfTestCases } from './cases/index.ts';
import type {
	PdfTestCase,
	PdfTestContext,
	PdfTestEngine,
} from './cases/types.ts';

function printCaseList(): void {
	console.log('Available PDF test cases:');
	for (const testCase of pdfTestCases) {
		console.log(`- ${testCase.name}: ${testCase.description}`);
	}
}

function resolveArgs(args: string[]) {
	const { values, positionals: requestedNames } = parseArgs({
		args,
		allowPositionals: true,
		options: {
			engine: { type: 'string', default: 'jspdf' },
			list: { type: 'boolean' },
		},
	});
	const engineName = values.engine;
	if (
		engineName !== 'jspdf' &&
		engineName !== 'typst' &&
		engineName !== 'typst-direct'
	) {
		return {
			errMsg: `Unknown PDF engine: ${engineName}. Use jspdf, typst or typst-direct.`,
		};
	}
	if (values.list) {
		return { list: true };
	}

	if (requestedNames.length === 0) {
		return { cases: pdfTestCases, engineName, list: false };
	}

	const selected = pdfTestCases.filter((testCase) =>
		requestedNames.includes(testCase.name),
	);
	const missing = requestedNames.filter(
		(name) => !selected.some((testCase) => testCase.name === name),
	);

	if (missing.length > 0) {
		return { errMsg: `Unknown test case(s): ${missing.join(', ')}` };
	}

	return { cases: selected, engineName, list: false };
}

async function main(): Promise<void> {
	const args = process.argv.slice(2);
	const { cases, engineName, list, errMsg } = resolveArgs(args);
	if (errMsg !== undefined) {
		console.error(errMsg);
		printCaseList();
		process.exitCode = 1;
		return;
	} else if (list) {
		printCaseList();
		return;
	} else if (!cases?.length) {
		console.error('No test cases selected.');
		printCaseList();
		process.exitCode = 1;
		return;
	}

	if (engineName === 'typst-direct') return render(direct, cases, engineName);
	return engineName === 'typst'
		? render(typst, cases, 'typst')
		: render(jspdf, cases, '');
}

async function render(
	engine: PdfTestEngine,
	cases: PdfTestCase[],
	subdir: string,
) {
	const outputDir = path.resolve('playground', 'output', subdir);
	await mkdir(outputDir, { recursive: true });

	const now = new Date();
	const context: PdfTestContext = {
		now,
		nowIso: now.toISOString(),
		deterministic: false,
		direct: engine === direct,
	};

	for (const testCase of cases) {
		const renderer = new engine.Renderer({
			...exampleOptions,
			backgroundColor: [255, 255, 255],
		});

		await testCase.build(renderer, context);
		const { pdf, diagnostics } = await renderer.toUint8Array();
		if (!pdf) throw new Error(JSON.stringify(diagnostics.errors));
		for (const warning of diagnostics.warnings) console.warn(warning.message);
		const outputPath = path.join(outputDir, `${testCase.name}.pdf`);
		await writeFile(outputPath, pdf);
		console.log(`Rendered: ${outputPath}`);
	}
}

main().catch((error) => {
	console.error(error);
	process.exitCode = 1;
});
