import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import * as jspdf from '#jspdf';
import * as typst from '#typst';
import { pdfTestCases } from './cases/index.ts';
import type { PdfTestContext, PdfTestEngine } from './cases/types.ts';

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
	if (engineName !== 'jspdf' && engineName !== 'typst') {
		return { errMsg: `Unknown PDF engine: ${engineName}. Use jspdf or typst.` };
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
	if (errMsg) {
		console.error(errMsg);
		printCaseList();
		process.exitCode = 1;
		return;
	} else if (list) {
		printCaseList();
		return;
	} else if (cases.length === 0) {
		console.error('No test cases selected.');
		printCaseList();
		process.exitCode = 1;
		return;
	}

	const engine: PdfTestEngine = engineName === 'typst' ? typst : jspdf;
	const outputDir = path.resolve(
		'playground',
		'output',
		engineName === 'typst' ? 'typst' : '',
	);
	await mkdir(outputDir, { recursive: true });

	const now = new Date();
	const context: PdfTestContext = {
		now,
		nowIso: now.toISOString(),
		deterministic: false,
	};

	for (const testCase of cases) {
		const renderer = new engine.Renderer({
			marginBottom: 24,
			marginLeft: 24,
			marginRight: 24,
			marginTop: 24,
			backgroundColor: [255, 255, 255],
		});

		await testCase.build(engine, renderer, context);
		const outputBasePath = path.join(outputDir, testCase.name);
		const { diagnostics } = await renderer.save(outputBasePath);
		if (diagnostics.errors.length)
			throw new Error(JSON.stringify(diagnostics.errors));
		for (const warning of diagnostics.warnings) console.warn(warning.message);
		console.log(`Rendered: ${outputBasePath}.pdf`);
	}
}

main().catch((error) => {
	console.error(error);
	process.exitCode = 1;
});
