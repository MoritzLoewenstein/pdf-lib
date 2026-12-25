import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { PdfTestEngine } from './cases/types.ts';

// npm ships the compiler but not the playground. Pair each tarball with its source.
const releases = [
	{
		version: '3.0.0',
		commit: '3fd7860e4458c4e4b4deeb3144b28fbe02551ebe',
		sha512:
			'pbDcyvCu76nWe0zdd5k4t65cXsE9iZb5XBPCJD8zLkaf6dO+kHmZEKv9oPEsi7GInBPW1ESnh6C1hLIMH/ppyA==',
	},
	{
		version: '3.1.0',
		commit: 'e957bda4954dac452aab48f0d6f745bea44872f3',
		sha512:
			'llzaNq6fEJ8pqksXizwdaiORZ2jeIWmNah6PinXUj0BELjwfNfJ9Pi3A6lFvIQA7ahAD7/eSoU6lV05we7ElSg==',
	},
	{
		version: '3.2.0',
		commit: '1c7b1445ba5cc705a4e2a4808f139b6e2d381f3a',
		sha512:
			'88qi23YJANiCZXJucWQf1BI7KFBjlrJa8Z5/tUYQIb+h1UDOlq/2MIjF3wQ3pauTxPMw5HvcbbiKDQ+xnzyCUA==',
	},
	{
		version: '3.3.0',
		commit: '06a947b2eb35f8ef1d265bb9a51d44fb4e351ee3',
		sha512:
			'AalZZHBVG2IDcKgcx25wV9oLgnjWrxBatMotP+NzyGiCRnELZonqvLcuAgJDtYLUW9BDjtJqGQGSx02tTercOA==',
	},
	{
		version: '3.4.0',
		commit: '18326f458ca8f9350731581caaab15e09c505412',
		sha512:
			'Z7+UHWv8uimMdpemTtLEadkOpkBLEqQROAJT12LRIVnm+TZtVJ2of2xgJlfmc5ttVJb/r10cQT7naL5vg4kf2w==',
	},
	{
		version: '3.5.0',
		commit: '9e4efbb4a2650f495df84e2bb824bbc92040070c',
		sha512:
			'OR4gMMlvQ0hEO3At0jPuol0ANbli0DSZyZGWANgsxTl6WOGJC58Iz0Lk/5MRrUSBve+rZxI/iDcA6l1TgX9b7w==',
	},
	{
		version: '3.6.0',
		commit: '548c2650ca6f9774115dd71d5259e46f1c610465',
		sha512:
			'p08ax1TBmviy5pI0uJ4/vh1gSKVSyRL5oyJYGETEK46MbeySUXCC4l+GigcTbbaf4mUZPvmalSiQ2U7bfet6yA==',
	},
	{
		version: '3.7.0',
		commit: '2adf49e4e4e48dee940918f2c419f50ffdfd655d',
		sha512:
			'wrxehOQFhYNCKwo3oHzLOVypxGwbZu6g38vMuvrrRtspGhIy8/Kjnf/M5K4h5HMf2Jd/NGk+n0YAHDU36mRYig==',
	},
	{ version: '4.0.0' },
];

async function prepare(
	dir: string,
	{ version, commit, sha512 }: (typeof releases)[number],
) {
	mkdirSync(dir);
	writeFileSync(join(dir, 'index.ts'), "export * from './dist/index.js';\n");
	if (!commit) {
		// Benchmark the release candidate with its own built nodes and compiler.
		const { default: pkg } = await import('../package.json', {
			with: { type: 'json' },
		});
		assert.equal(pkg.version, version);
		execFileSync('pnpm', ['build'], { stdio: 'inherit' });
		for (const path of [
			'dist',
			'package.json',
			'playground/cases',
			'images',
			'tests/fixtures',
		])
			cpSync(path, join(dir, path), { recursive: true });
		return;
	}
	const input = execFileSync(
		'git',
		['archive', commit, 'playground/cases', 'images', 'tests/fixtures'],
		{ maxBuffer: 32 * 1024 * 1024 },
	);
	execFileSync('tar', ['-xf', '-', '-C', dir], { input });
	const response = await fetch(
		`https://registry.npmjs.org/@moritzloewenstein/pdf-lib/-/pdf-lib-${version}.tgz`,
	);
	assert(response.ok, `Downloading ${version}: ${response.status}`);
	const tgz = await response.bytes();
	assert.equal(createHash('sha512').update(tgz).digest('base64'), sha512);
	execFileSync('tar', ['-xzf', '-', '--strip-components=1', '-C', dir], {
		input: tgz,
	});
}

export type Round = Record<string, number>;
export type Results = Record<string, { typst: Round[]; jspdf: Round[] }>;

async function measure(engine: string, offset: number) {
	const base = pathToFileURL(`${process.cwd()}/`);
	const { Renderer }: PdfTestEngine = await import(
		new URL(`dist/${engine}.js`, base).href
	);
	const {
		pdfTestCases: cases,
		exampleOptions,
	}: typeof import('./cases/index.ts') = await import(
		new URL('playground/cases/index.ts', base).href
	);
	const nowIso = '2026-01-01T00:00:00.000Z';
	const context = { nowIso, now: new Date(nowIso), deterministic: true };
	const rounds: Round[] = [];
	for (let round = -2; round < 5; round++) {
		const times: Round = {};
		for (let i = 0; i < cases.length; i++) {
			const example = cases[(i + round + 2 + offset) % cases.length];
			const renderer = new Renderer({
				...exampleOptions,
				backgroundColor: [255, 255, 255],
			});
			await example.build(renderer, context);
			const start = performance.now();
			const { pdf, diagnostics } = await renderer.toUint8Array();
			times[example.name] = performance.now() - start;
			assert(
				pdf && Buffer.from(pdf.subarray(0, 5)).toString() === '%PDF-',
				`${example.name}: ${JSON.stringify(diagnostics.errors)}`,
			);
		}
		if (round >= 0) rounds.push(times);
	}
	return rounds;
}

async function benchmark() {
	const output = join(import.meta.dirname, 'output');
	mkdirSync(output, { recursive: true });
	const temp = mkdtempSync(join(output, 'releases-'));
	const legacy = join(temp, 'legacy');
	const jspdf5 = join(temp, 'jspdf5');
	const directory = (version: string) =>
		join(
			/^3\.[0-5]\./.test(version)
				? legacy
				: version === '3.6.0'
					? jspdf5
					: temp,
			version,
		);
	const results: Results = {};
	try {
		// Only 3.0–3.5 used upstream jsPDF and the older justification algorithm.
		for (const [dir, ...packages] of [
			[legacy, 'jspdf@4.2.1', 'fast-justify@0.0.2'],
			[jspdf5, '@moritzloewenstein/jspdf@5.1.0'],
		]) {
			mkdirSync(dir);
			execFileSync('npm', [
				'install',
				'--prefix',
				dir,
				'--ignore-scripts',
				'--no-audit',
				'--no-fund',
				...packages,
			]);
		}
		for (const release of releases) {
			console.log(`Preparing ${release.version}`);
			await prepare(directory(release.version), release);
			results[release.version] = { typst: [], jspdf: [] };
		}
		// Reverse the order on the second pass to balance startup and machine drift.
		const jobs = releases.flatMap(({ version }) =>
			(['typst', 'jspdf'] as const).map((engine) => ({ version, engine })),
		);
		for (const offset of [0, 4]) {
			for (const { version, engine } of jobs) {
				console.log(`Benchmarking ${version} ${engine}`);
				const json = execFileSync(
					process.execPath,
					[import.meta.filename, engine, String(offset)],
					{ cwd: directory(version), encoding: 'utf8' },
				);
				results[version][engine].push(...JSON.parse(json));
			}
			jobs.reverse();
		}
		writeFileSync(
			join(output, 'benchmarks.json'),
			JSON.stringify({ node: process.versions.node, results }, null, 2),
		);
	} finally {
		rmSync(temp, { recursive: true, force: true });
	}
}

if (process.argv[2])
	console.log(
		JSON.stringify(await measure(process.argv[2], Number(process.argv[3]))),
	);
else await benchmark();
