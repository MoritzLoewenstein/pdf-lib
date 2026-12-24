// Direct constructs native elements, so it needs the show rules but no
// scripting globals. Library is non-exhaustive: build a private copy of the
// pinned fork until it offers a layout-only LibraryBuilder upstream.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
	cpSync,
	existsSync,
	mkdirSync,
	readFileSync,
	writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';

const { packages } = JSON.parse(
	execFileSync(
		'cargo',
		[
			'metadata',
			'--format-version=1',
			'--locked',
			'--offline',
			'--filter-platform=wasm32-unknown-unknown',
		],
		{ maxBuffer: 16 * 1024 * 1024 },
	),
);
const lib = packages.find((p) => p.name === 'typst-library');
const source = new URL(lib.source.slice('git+'.length));
const rev = source.searchParams.get('rev');
assert.equal(rev, source.hash.slice(1));
const root = join(dirname(lib.manifest_path), '../..');
const fingerprint = createHash('sha256')
	.update(readFileSync(import.meta.filename))
	.digest('hex')
	.slice(0, 16);
const dest = `target/direct-typst/${rev}-${fingerprint}`;
const crates = ['typst-library', 'typst-layout'];
const ready = join(dest, '.ready');
console.log(
	`paths = ${JSON.stringify(crates.map((name) => `${dest}/crates/${name}`))}`,
);
if (existsSync(ready)) process.exit(0);
mkdirSync(dest, { recursive: true });
// Keep workspace dependencies on the same Git source as Cargo.lock.
const manifest = readFileSync(join(root, 'Cargo.toml'), 'utf8')
	.replace(/^members = .*$/m, 'members = ["crates/*"]')
	.replace(/^default-members = .*$/m, '')
	.replaceAll(
		/path = "crates\/typst[^"]*"/g,
		`git = "${source.origin}${source.pathname}", rev = "${rev}"`,
	);
writeFileSync(join(dest, 'Cargo.toml'), manifest);
for (const name of crates) {
	const path = `crates/${name}`;
	cpSync(join(root, path), join(dest, path), { recursive: true });
}

function patch(file, before, after) {
	const path = join(dest, 'crates', file);
	const text = readFileSync(path, 'utf8');
	assert.equal(text.split(before).length, 2, `Review Direct patch for ${file}`);
	writeFileSync(path, text.replace(before, after));
}
patch(
	'typst-library/src/lib.rs',
	`        let math = math::module();
        let inputs = self.inputs.unwrap_or_default();
        let global = global(&self.formats, math.clone(), inputs);`,
	`        let math = Module::new("math", Scope::new());
        let global = Module::new("global", Scope::new());`,
);
// Direct links and counters are native. The node format has no scripting,
// equations, form fields, figure captions or scholarly references.
for (const rule of [
	'RAW',
	'RAW_LINE',
	'CITE_GROUP',
	'BIBLIOGRAPHY',
	'REF',
	'CSL_LIGHT',
	'CSL_INDENT',
	'EQUATION',
	'FIGURE',
	'FIGURE_CAPTION',
	'QUOTE',
	'FOOTNOTE',
	'FOOTNOTE_ENTRY',
	'OUTLINE',
	'OUTLINE_ENTRY',
	'TERMS',
	'TITLE',
	'DIVIDER',
	'FORM',
	'FORM_BUTTON',
	'FORM_CHECKBOX',
	'FORM_RADIO_GROUP',
	'FORM_RADIO',
	'FORM_TEXTBOX',
	'FORM_CHOICE',
	'FORM_SIGNATURE',
	'FORM_LABEL',
	'FORM_WIDGET',
]) {
	patch(
		'typst-layout/src/rules.rs',
		`    rules.register(Paged, ${rule}_RULE);`,
		'',
	);
}
writeFileSync(ready, '');
