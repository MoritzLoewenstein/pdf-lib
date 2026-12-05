import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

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
	['jsPDF', 'index.ts'],
	['Typst', 'typst.ts'],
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
		const type = parameter.type?.getText();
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

function optionFields(checker, type) {
	// The instantiated type includes inherited properties, overrides, and the
	// concrete arguments of generic bases (e.g. ImageSettings sizing).
	return checker.getPropertiesOfType(type).flatMap((property) => {
		const member = property.valueDeclaration;
		if (member?.kind !== SyntaxKind.PropertySignature) return [];
		const resolved = checker.getTypeOfSymbolAtLocation(property, member);
		if (resolved.flags & TypeFlags.Never) return [];
		const { text } = member.getSourceFile();
		const comments = (getLeadingCommentRanges(text, member.pos) ?? [])
			.map(({ pos, end }) => text.slice(pos, end))
			.filter((comment) => comment.startsWith('/**'));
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
		return [
			{
				name: property.name,
				type: resolved,
				optional: Boolean(member.questionToken),
				comment: comments.join('\n'),
				text: lines.join('\n'),
			},
		];
	});
}

function interfaceText(name, fields) {
	return fields.length
		? `interface ${name} {\n${fields.map(({ text }) => indent(text)).join('\n')}\n}`
		: `interface ${name} {}`;
}

function engineApi(program, entry) {
	const checker = program.getTypeChecker();
	const source = program.getSourceFile(join(root, entry));
	if (!source) throw new Error(`Missing API entry point: ${entry}`);
	const module = checker.getSymbolAtLocation(source);
	const exports = checker.getExportsOfModule(module);
	const constructors = new Map();
	const common = new Map();
	const node = originalSymbol(
		checker,
		exports.find((symbol) => symbol.name === 'Node'),
	);
	const nodeType = checker.getTypeOfSymbolAtLocation(
		node,
		node.valueDeclaration,
	);
	const [nodeSignature] = checker.getSignaturesOfType(
		nodeType,
		SignatureKind.Construct,
	);
	for (const field of optionFields(
		checker,
		checker.getTypeAtLocation(nodeSignature.declaration.parameters[1].type),
	)) {
		common.set(field.name, field);
	}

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
		if (!signatures.length) continue;
		const lines = [];
		const shapes = new Set();
		const options = new Set();
		const separateOptions = ['Renderer', 'GridCell', 'TableCell'].includes(
			exported.name,
		);
		const grid = exported.name === 'Grid' || exported.name === 'Table';
		for (const signature of signatures) {
			const declaration = signature.declaration;
			if (!declaration?.parameters) {
				throw new Error(`Missing constructor declaration for ${exported.name}`);
			}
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
				const typeNode = parameter.type;
				if (
					typeNode?.kind === SyntaxKind.TypeReference &&
					/(Settings|Options)$/.test(typeNode.typeName.getText())
				) {
					const fields = optionFields(
						checker,
						checker.getTypeAtLocation(typeNode),
					).filter((field) => {
						const shared = common.get(field.name);
						return (
							separateOptions ||
							!shared ||
							shared.type !== field.type ||
							shared.optional !== field.optional ||
							(!grid && shared.comment !== field.comment)
						);
					});
					if (fields.length)
						options.add(interfaceText(typeNode.typeName.getText(), fields));
				}
			}
		}
		constructors.set(exported.name, {
			text: lines.join('\n'),
			shape: [...shapes].join('\n'),
			options: [...options],
		});
	}
	// These shared value types also appear inside constructor parameters or options.
	const values = new Map(
		['HeadingStyle', 'ListStyle', 'PaddingSettings', 'RichTextRun'].map(
			(name) => {
				const symbol = originalSymbol(
					checker,
					exports.find((symbol) => symbol.name === name),
				);
				return [
					name,
					interfaceText(
						name,
						optionFields(checker, checker.getDeclaredTypeOfSymbol(symbol)),
					),
				];
			},
		),
	);
	return {
		common: interfaceText('NodeSettings', [...common.values()]),
		constructors,
		values,
	};
}

function renderEntries(collections, render, key) {
	const names = [
		...new Set(collections.flatMap((entries) => [...entries.keys()])),
	].sort();
	return names.map((name) => {
		const entries = collections.map((map) => map.get(name));
		const [first, second] = entries;
		const details =
			first && second && key(first) === key(second)
				? render(first)
				: entries
						.flatMap((entry, i) =>
							entry ? [`**${engines[i][0]}**`, render(entry)] : [],
						)
						.join('\n\n');
		return `### ${name}\n\n${details}`;
	});
}

/** Generate the node API from the same public entry points consumers import. */
export function apiReference() {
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
	return [
		'## API constructors',
		'Signatures and options are generated from the public entry points. Unless labeled by engine, they apply to both.',
		'### Shared node settings',
		'Most nodes accept these settings. Their entries below show only additional settings or differences from this list. `Grid` and `Table` share `maxWidth`, `marginTop`, `marginBottom`, and the padding settings; their `width` is listed below because it accepts only `Length`. `PageBreak` does not take box settings. The `Renderer` and cell constructors list their own options in full.',
		code(data[0].common),
		...renderEntries(
			data.map(({ constructors }) => constructors),
			({ text, options }) =>
				[
					code(text),
					...(options.length ? ['**Options**', ...options.map(code)] : []),
				].join('\n\n'),
			({ shape, options }) => JSON.stringify([shape, options]),
		),
		'## Shared value types',
		...renderEntries(
			data.map(({ values }) => values),
			code,
			(text) => text,
		),
	].join('\n\n');
}
