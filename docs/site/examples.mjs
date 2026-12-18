import { cp, readFile, writeFile } from 'node:fs/promises';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import ts from 'typescript-docs';
import { Renderer } from '../../jspdf.ts';
import { exampleOptions, pdfTestCases } from '../../playground/cases/index.ts';

const dist = new URL('./dist/', import.meta.url);
const titles = {
	'low-water': 'Low Water',
	typography: 'Reading Type',
	'line-height': 'Line height & trim',
	'test-everything': 'Orbit After Dark',
	'paginated-report': 'Report pagination',
	'delta-node': 'Quill Delta rich text',
	'text-orientation': 'Text orientation',
	'basic-layout': 'Rows and page flow',
	'image-auto-size': 'Automatic image sizing',
	'image-max-fit': 'Image size limits',
};

// Flatten the case and its helpers into the function body used by the editor.
async function editorSource(name) {
	const nodes = new Set();
	const lines = [
		`const renderer = new pdf.Renderer(${JSON.stringify(exampleOptions)});`,
	];
	async function include(file) {
		const url = new URL(`../../playground/cases/${file}`, import.meta.url);
		const source = ts.createSourceFile(
			file,
			await readFile(url, 'utf8'),
			ts.ScriptTarget.Latest,
		);
		for (const statement of source.statements) {
			if (ts.isImportDeclaration(statement)) {
				const clause = statement.importClause;
				if (clause.isTypeOnly) continue;
				const path = statement.moduleSpecifier.text;
				if (path === '../../index.ts') {
					for (const item of clause.namedBindings.elements) {
						if (!item.isTypeOnly) nodes.add(item.name.text);
					}
				} else if (path === './example-image.ts') {
					lines.push(
						"const exampleImage = file => new URL('images/' + file, location.href).href;",
					);
				} else if (path === './example-font.ts') {
					lines.push(
						"const exampleFont = file => new URL('fonts/' + file, location.href).href;",
					);
				} else await include(path);
			} else if (
				ts.isVariableStatement(statement) &&
				statement.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)
			) {
				const definition =
					statement.declarationList.declarations[0].initializer;
				const build = definition.properties.find(
					(p) => p.name.text === 'build',
				);
				if (build.parameters.length > 1)
					lines.push('const context = { nowIso: new Date().toISOString() };');
				lines.push(build.body.getText(source).slice(1, -1));
			} else lines.push(statement.getText(source).replace(/^export /, ''));
		}
	}
	await include(`${name}.ts`);
	lines.unshift(`const { ${[...nodes].join(', ')} } = pdf;`);
	lines.push('return renderer;');
	return ts
		.transpile(lines.join('\n'), {
			alwaysStrict: false,
			target: ts.ScriptTarget.ESNext,
			module: ts.ModuleKind.ESNext,
		})
		.trim();
}

await cp(new URL('../../images/', import.meta.url), new URL('images/', dist), {
	recursive: true,
});
for (const file of ['DejaVuSerif-Bold.ttf', 'DejaVuSans-LICENSE.txt']) {
	await cp(
		new URL(`../../tests/fixtures/${file}`, import.meta.url),
		new URL(`fonts/${file}`, dist),
	);
}
const cards = [];
const templates = [];
for (const [name, title] of Object.entries(titles)) {
	const example = pdfTestCases.find((item) => item.name === name);
	const renderer = new Renderer(exampleOptions);
	await example.build(renderer);
	const { pdf, diagnostics } = await renderer.toUint8Array();
	if (!pdf) throw new Error(`${name}: ${JSON.stringify(diagnostics.errors)}`);
	const task = getDocument({ data: pdf });
	const document = await task.promise;
	const page = await document.getPage(1);
	const viewport = page.getViewport({ scale: 0.85 });
	const { canvas } = document.canvasFactory.create(
		viewport.width,
		viewport.height,
	);
	await page.render({ canvas, viewport }).promise;
	await writeFile(
		new URL(`${name}.webp`, dist),
		canvas.toBuffer('image/webp', 90),
	);
	const pages = document.numPages;
	await task.destroy();
	cards.push(`<a class="example-card" href="./playground.html?example=${name}">
		<div><img src="./${name}.webp" alt="" loading="lazy"></div>
		<strong>${title}</strong><small>${pages} ${pages === 1 ? 'page' : 'pages'}</small>
	</a>`);
	templates.push({ name, title, code: await editorSource(name) });
}

for (const [file, marker, value] of [
	['examples.html', '{{examples}}', cards.join('\n')],
	[
		'playground.html',
		'"{{templates}}"',
		JSON.stringify(templates).replaceAll('<', '\\u003c'),
	],
]) {
	const url = new URL(file, dist);
	const html = await readFile(url, 'utf8');
	if (!html.includes(marker)) throw new Error(`Missing ${marker} in ${file}`);
	await writeFile(
		url,
		html.replace(marker, () => value),
	);
}
