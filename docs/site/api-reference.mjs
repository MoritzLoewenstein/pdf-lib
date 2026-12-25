import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { properties, webSupport } from './web-support.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const lib = join(root, 'node_modules', 'typescript-docs', 'lib');
// Use the compiler without its Node host setup. Parcel 3's JS runtime has
// no timers or subprocesses and tracks the reads made by our read-only host.
const compiler = { exports: {} };
new Function(
	'module',
	'process',
	readFileSync(join(lib, 'typescript.js'), 'utf8'),
)(compiler);
const ts = compiler.exports;
const {
	getLeadingCommentRanges,
	SyntaxKind,
	SignatureKind,
	SymbolFlags,
	TypeFlags,
} = ts;

const engines = [
	['jsPDF', 'jspdf.ts'],
	['Typst', 'typst.ts'],
	['Shared', 'index.ts'],
];

function originalSymbol(checker, symbol) {
	if (!symbol) throw new Error('Could not resolve API symbol');
	return symbol.flags & SymbolFlags.Alias
		? checker.getAliasedSymbol(symbol)
		: symbol;
}

const code = (source) => `\`\`\`ts\n${source}\n\`\`\``;
const indent = (source) => source.replace(/^/gm, '  ');

function signatureText(name, parameters) {
	const args = parameters.map((parameter) => {
		const declared = parameter.type?.getText();
		const generic = parameter.parent.parent.typeParameters?.find(
			(p) => p.name.getText() === declared,
		);
		const type = generic?.constraint?.getText() ?? declared;
		// Show argument names, not the implementation's internal destructuring.
		const label =
			parameter.name.kind === SyntaxKind.Identifier
				? parameter.name.getText()
				: name === 'Renderer'
					? 'options'
					: 'settings';
		const optional = parameter.questionToken || parameter.initializer;
		return `${parameter.dotDotDotToken ? '...' : ''}${label}${optional ? '?' : ''}${type ? `: ${type}` : ''}`;
	});
	const line = `new ${name}(${args.join(', ')})`;
	return line.length <= 86
		? line
		: `new ${name}(\n${args.map((arg) => indent(`${arg},`)).join('\n')}\n)`;
}

function optionFields(checker, type, styles) {
	// The instantiated type includes inherited properties, overrides, and the
	// concrete arguments of generic bases (e.g. ImageSettings sizing).
	return checker.getPropertiesOfType(type).flatMap((property) => {
		const member = property.valueDeclaration ?? property.declarations?.[0];
		if (member?.kind !== SyntaxKind.PropertySignature) return [];
		const resolved = checker.getTypeOfSymbolAtLocation(property, member);
		// An optional `never` resolves to `undefined`, but is not a usable option.
		if (resolved.flags & (TypeFlags.Never | TypeFlags.Undefined)) return [];
		const { text } = member.getSourceFile();
		const comments = (getLeadingCommentRanges(text, member.pos) ?? [])
			.map(({ pos, end }) => text.slice(pos, end))
			.filter((comment) => comment.startsWith('/**'));
		if (comments.some((comment) => comment.includes('@internal'))) return [];
		if (styles && properties.has(property.name)) {
			// Use the resolved union: Column and Page allow either gap or rowGap.
			const value = checker.typeToString(
				resolved,
				member,
				ts.TypeFormatFlags.NoTruncation,
			);
			styles.set(property.name, value.replace(/ \| undefined$/, ''));
			// Keep required settings visible at the call site.
			if (property.flags & SymbolFlags.Optional) return [];
		}
		const declared = checker.getTypeAtLocation(member.type);
		// Avoid exposing private aliases such as Typst's Orientation.
		const alias = resolved.aliasSymbol?.declarations?.[0];
		const privateUnion =
			alias?.kind === SyntaxKind.TypeAliasDeclaration &&
			alias.type.kind === SyntaxKind.UnionType &&
			!alias.typeParameters &&
			!alias.modifiers?.some((m) => m.kind === SyntaxKind.ExportKeyword)
				? alias.type.getText()
				: undefined;
		const field =
			privateUnion || declared !== resolved
				? `${member.name.getText()}${member.questionToken ? '?' : ''}: ${privateUnion ?? checker.typeToString(resolved, member)};`
				: member.getText();
		const lines = [...comments, field].map((part) =>
			part.replace(/^\t/gm, '').replaceAll('\t', '  '),
		);
		return [lines.join('\n')];
	});
}

function interfaceText(name, fields) {
	return fields.length
		? `interface ${name} {\n${fields.map(indent).join('\n')}\n}`
		: `interface ${name} {}`;
}

function engineApi(program, entry) {
	const checker = program.getTypeChecker();
	const source = program.getSourceFile(join(root, entry));
	if (!source) throw new Error(`Missing API entry point: ${entry}`);
	const module = checker.getSymbolAtLocation(source);
	const exports = checker.getExportsOfModule(module);
	const constructors = new Map();

	for (const exported of exports) {
		const symbol = originalSymbol(checker, exported);
		if (!symbol.valueDeclaration) continue;
		const type = checker.getTypeOfSymbolAtLocation(
			symbol,
			symbol.valueDeclaration,
		);
		const signatures = checker.getSignaturesOfType(
			type,
			SignatureKind.Construct,
		);
		if (!signatures.length && exported.name !== 'Ref') continue;
		const lines = [];
		const shapes = new Set();
		const options = new Set();
		const styles = new Map();
		for (const signature of signatures) {
			const declaration = signature.declaration;
			if (!declaration?.parameters) {
				throw new Error(`Missing constructor declaration for ${exported.name}`);
			}
			if (signature.getJsDocTags().some((tag) => tag.name === 'internal'))
				continue;
			const parameters = declaration.parameters;
			lines.push(signatureText(exported.name, parameters));
			// Argument names can differ across engines without changing the API.
			shapes.add(
				JSON.stringify(
					parameters.map((p) => [
						p.type?.getText(),
						Boolean(p.questionToken || p.initializer),
						Boolean(p.dotDotDotToken),
					]),
				),
			);
			for (const parameter of parameters) {
				// Link adds a required href to TextSettings via an intersection.
				const typeNode =
					parameter.type?.kind === SyntaxKind.IntersectionType
						? parameter.type.types[0]
						: parameter.type;
				if (
					typeNode?.kind === SyntaxKind.TypeReference &&
					/(Settings|Options)$/.test(typeNode.typeName.getText())
				) {
					const fields = optionFields(
						checker,
						checker.getTypeAtLocation(typeNode),
						styles,
					);
					if (fields.length)
						options.add(interfaceText(typeNode.typeName.getText(), fields));
				}
			}
		}
		for (const method of type.getProperties()) {
			const member = method.valueDeclaration;
			if (!member || method.name === 'prototype') continue;
			const methodType = checker.getTypeOfSymbolAtLocation(method, member);
			for (const signature of methodType.getCallSignatures()) {
				lines.push(
					`${exported.name}.${method.name}${checker.signatureToString(signature, member)}`,
				);
			}
		}
		constructors.set(exported.name, {
			text: lines.join('\n'),
			shape: [...shapes].join('\n'),
			options: [...options],
			styles,
		});
	}
	if (entry !== 'index.ts') return { constructors, values: new Map() };

	const headings = ['H1', 'H2', 'H3', 'H4', 'H5', 'H6'];
	constructors.set('H1-H6', {
		...constructors.get('H1'),
		text: headings.map((name) => constructors.get(name).text).join('\n'),
	});
	for (const name of headings) constructors.delete(name);

	// These shared value types also appear inside constructor parameters or options.
	const values = new Map(
		[
			'CellDefaults',
			'ColorInput',
			'DocumentMetadata',
			'FontFaceOptions',
			'HeadingStyle',
			'LinkStyle',
			'ListItem',
			'ListStyle',
			'Measurement',
			'MeasureOptions',
			'PaddingSettings',
			'Reference',
			'PageMargins',
			'PageNumberOptions',
			'ParagraphContent',
			'RGBAColor',
			'RGBColor',
			'RichText',
			'RichTextRun',
			'TextContent',
		].map((name) => {
			const symbol = originalSymbol(
				checker,
				exports.find((symbol) => symbol.name === name),
			);
			const declaration = symbol.declarations[0];
			const styles = new Map();
			if (ts.isTypeAliasDeclaration(declaration))
				return [
					name,
					{ text: `type ${name} = ${declaration.type.getText()};`, styles },
				];
			const fields = optionFields(
				checker,
				checker.getDeclaredTypeOfSymbol(symbol),
				name === 'Measurement' || name === 'MeasureOptions'
					? undefined
					: styles,
			);
			return [
				name,
				{ text: fields.length ? interfaceText(name, fields) : '', styles },
			];
		}),
	);
	return { constructors, values };
}

function renderEntries(collections, render, key) {
	const names = [
		...new Set(collections.flatMap((entries) => [...entries.keys()])),
	].sort();
	return names.map((name) => {
		const entries = collections.map((map) => map.get(name));
		const [first, second, shared] = entries;
		const details = shared
			? render(shared)
			: first && second && key(first) === key(second)
				? render(first)
				: entries
						.flatMap((entry, i) =>
							entry ? [`**${engines[i][0]}**`, render(entry)] : [],
						)
						.join('\n\n');
		const styles = shared?.styles ?? first?.styles ?? second.styles;
		const link = styles.size
			? `[Web support for ${name}](./web-support.md#${name})`
			: '';
		return {
			name,
			styles,
			markdown: [`### ${name}`, details, link].filter(Boolean).join('\n\n'),
		};
	});
}

function contentsGroup(label, links) {
	return `<p><strong>${label}</strong></p>\n<ul>\n${links
		.map(({ name }) => `<li><a href="#${name.toLowerCase()}">${name}</a></li>`)
		.join('\n')}\n</ul>`;
}

/** Generate the node API from the same public entry points consumers import. */
export function apiReference(page) {
	const fileExists = (path) => existsSync(path) && statSync(path).isFile();
	const readFile = (path) =>
		fileExists(path) ? readFileSync(path, 'utf8') : undefined;
	const program = ts.createProgram({
		rootNames: engines.map(([, entry]) => join(root, entry)),
		options: {
			module: ts.ModuleKind.ESNext,
			moduleResolution: ts.ModuleResolutionKind.Bundler,
			types: [],
		},
		host: {
			readFile,
			fileExists,
			directoryExists: (path) =>
				existsSync(path) && statSync(path).isDirectory(),
			getSourceFile(path, target) {
				const source = readFile(path);
				return source === undefined
					? undefined
					: ts.createSourceFile(path, source, target, true);
			},
			getCurrentDirectory: () => root,
			getDefaultLibFileName: () => join(lib, 'lib.es5.d.ts'),
			getCanonicalFileName: (path) => path,
			getNewLine: () => '\n',
			useCaseSensitiveFileNames: () => true,
		},
	});
	const data = engines.map(([, entry]) => engineApi(program, entry));
	const constructors = renderEntries(
		data.map(({ constructors }) => constructors),
		({ text, options }) =>
			[
				code(text),
				...(options.length ? ['**Options**', ...options.map(code)] : []),
			].join('\n\n'),
		({ shape, options }) => JSON.stringify([shape, options]),
	);
	const values = renderEntries(
		data.map(({ values }) => values),
		({ text }) => text && code(text),
		({ text }) => text,
	);
	if (page === 'web-support') return webSupport([...constructors, ...values]);
	const layoutNames = [
		'Node',
		'Column',
		'Row',
		'PageBreak',
		'Page',
		'Grid',
		'Cell',
	];
	const renderingNames = ['Renderer', 'CustomNode', 'LayoutNode'];
	const layout = layoutNames.flatMap((name) =>
		constructors.filter((entry) => entry.name === name),
	);
	return [
		'## Contents',
		[
			'<nav class="api-contents" aria-label="API contents">',
			contentsGroup(
				'Rendering',
				constructors.filter(({ name }) => renderingNames.includes(name)),
			),
			contentsGroup('Layout', layout),
			contentsGroup(
				'Content elements',
				constructors.filter(
					({ name }) =>
						!renderingNames.includes(name) && !layoutNames.includes(name),
				),
			),
			contentsGroup('Shared settings and types', values),
			'</nav>',
		].join('\n'),
		'## API constructors',
		'Import nodes and shared types from `@moritzloewenstein/pdf-lib`. Import `Renderer` and `RendererOptions` from `/jspdf` or `/typst`. Only jsPDF supports `CustomNode`, `LayoutNode` and layout factories. For Typst, use built-in nodes and inline references.',
		'For [remote Typst rendering](./usage-guide.md#render-typst-on-a-server), import the renderer and nodes together from `/typst-remote`. The local signatures below include methods and callbacks that the remote renderer cannot use.',
		'Only `/typst` exports `init(options?: { wasmUrl?: string | URL }): Promise<void>`. See [Warm up Typst before the first render](./usage-guide.md#warm-up-typst-before-the-first-render).',
		...constructors.map(({ markdown }) => markdown),
		'## Shared value types',
		...values.map(({ markdown }) => markdown),
	].join('\n\n');
}
