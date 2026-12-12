import { javascript } from '@codemirror/lang-javascript';
import { oneDark } from '@codemirror/theme-one-dark';
import { EditorView, lineNumbers } from '@codemirror/view';
import { minimalSetup } from 'codemirror';

const form = document.querySelector('#playground-form');
const engine = document.querySelector('#engine');
const runButton = document.querySelector('#run');
const status = document.querySelector('#status');
const counts = document.querySelector('#counts');
const issues = document.querySelector('#issues');
const issue = document.querySelector('#issue').content.firstElementChild;
const preview = document.querySelector('#preview');
let canvas = document.querySelector('#pdf-page');
const openPdf = document.querySelector('#open-pdf');
const pagination = document.querySelector('#pagination');
const previous = document.querySelector('#previous-page');
const next = document.querySelector('#next-page');
const pageNumber = document.querySelector('#page-number');

const examples = JSON.parse(document.querySelector('#templates').textContent);
const picker = document.querySelector('#example');
const requested = new URLSearchParams(location.search).get('example');
const detail = examples.find((item) => item.name === requested);
if (detail) {
	document.title = `${detail.title} · pdf-lib`;
	document.querySelector('h1').textContent = detail.title;
	document.querySelector('#all-examples').hidden = false;
	document.querySelector('#example-picker').hidden = true;
} else {
	for (const { title, name } of examples) picker.add(new Option(title, name));
}

function createEditor(example) {
	return new EditorView({
		parent: document.querySelector('#code'),
		state: example.state,
		doc: example.code,
		extensions: [
			minimalSetup,
			lineNumbers(),
			javascript(),
			oneDark,
			EditorView.lineWrapping,
			EditorView.contentAttributes.of({
				'aria-labelledby': 'code-label',
				'aria-describedby': 'code-help',
				autocapitalize: 'off',
			}),
			EditorView.updateListener.of((update) => {
				if (update.docChanged) scheduleRender();
			}),
		],
	});
}

let active = detail ?? examples[0];
let editor = createEditor(active);
let rendered;
let pending;
let timer;
let currentPage = 1;

function releasePreview() {
	if (!rendered) return;
	URL.revokeObjectURL(openPdf.href);
	rendered.task.destroy();
	rendered = undefined;
}

picker.addEventListener('change', () => {
	active.state = editor.state;
	editor.destroy();
	active = examples[picker.selectedIndex];
	editor = createEditor(active);
	currentPage = 1;
	releasePreview();
	canvas.hidden = pagination.hidden = openPdf.hidden = true;
	canvas.parentElement.scrollTop = 0;
	render();
});

function runInSandbox(source, selectedEngine, signal) {
	return new Promise((resolve, reject) => {
		const frame = document
			.querySelector('#runner')
			.content.firstElementChild.cloneNode();
		const channel = new MessageChannel();
		const timeout = setTimeout(
			() => finish(reject, new Error('Rendering timed out.')),
			60_000,
		);
		const cancel = () => finish(reject, signal.reason);
		signal.addEventListener('abort', cancel);
		function finish(settle, value) {
			signal.removeEventListener('abort', cancel);
			clearTimeout(timeout);
			channel.port1.close();
			frame.remove();
			settle(value);
		}
		channel.port1.onmessage = ({ data }) => finish(resolve, data);
		frame.addEventListener(
			'load',
			() => {
				// An opaque origin can only be addressed with '*'. The reply uses this run's private port.
				frame.contentWindow.postMessage(
					{ type: 'render', engine: selectedEngine, code: source },
					'*',
					[channel.port2],
				);
			},
			{ once: true },
		);
		document.body.append(frame);
	});
}

async function drawPage(pdfDocument, number) {
	const page = await pdfDocument.getPage(number);
	const viewport = page.getViewport({ scale: 1.6 });
	const target = canvas.cloneNode();
	target.width = viewport.width;
	target.height = viewport.height;
	await page.render({ canvas: target, viewport }).promise;
	return target;
}

function showPage(target, number) {
	const { numPages } = rendered.pdf;
	canvas.replaceWith(target);
	canvas = target;
	currentPage = number;
	canvas.hidden = false;
	canvas.setAttribute(
		'aria-label',
		`Rendered PDF, page ${number} of ${numPages}`,
	);
	pageNumber.textContent = `${number} / ${numPages}`;
	pagination.hidden = numPages < 2;
	previous.disabled = number === 1;
	next.disabled = number === numPages;
}

async function turnPage(offset) {
	const snapshot = rendered;
	const number = currentPage + offset;
	previous.disabled = next.disabled = true;
	try {
		const target = await drawPage(snapshot.pdf, number);
		if (snapshot === rendered) showPage(target, number);
	} catch (error) {
		if (snapshot !== rendered) return;
		previous.disabled = currentPage === 1;
		next.disabled = currentPage === snapshot.pdf.numPages;
		showDiagnostics({
			errors: [{ code: 'Page preview', message: error.message }],
			warnings: snapshot.diagnostics.warnings,
		});
	}
}

previous.addEventListener('click', () => turnPage(-1));
next.addEventListener('click', () => turnPage(1));

function showDiagnostics(report) {
	counts.replaceChildren();
	issues.replaceChildren();
	issues.hidden = !report || !(report.errors.length || report.warnings.length);
	if (issues.hidden) {
		counts.textContent = report ? 'No issues' : 'Pending…';
		return;
	}
	for (const [kind, entries] of [
		['error', report.errors],
		['warning', report.warnings],
	]) {
		if (!entries.length) continue;
		const badge = document.createElement('span');
		badge.className = kind;
		badge.textContent = `${entries.length} ${kind}${entries.length === 1 ? '' : 's'}`;
		counts.append(badge);
		for (const { code, path, message } of entries) {
			const item = issue.cloneNode(true);
			item.className = kind;
			item.querySelector('strong').textContent = code;
			item.querySelector('span').textContent = path ?? '';
			item.querySelector('p').textContent =
				code === 'empty-body-node'
					? 'Skipped a node with zero height. Add content or set a minimum height.'
					: message;
			issues.append(item);
		}
	}
	issues.scrollTop = 0;
}

function setStatus(kind, label, report) {
	status.dataset.kind = kind;
	if (status.textContent !== label) status.textContent = label;
	showDiagnostics(report);
	openPdf.textContent =
		kind === 'ready' ? 'Open PDF ↗' : 'Last successful PDF ↗';
	runButton.disabled = kind === 'rendering';
	preview.setAttribute('aria-busy', String(runButton.disabled));
}

function scheduleRender() {
	clearTimeout(timer);
	pending?.abort();
	if (rendered?.engine === engine.value && editor.state.doc.eq(rendered.doc)) {
		setStatus('ready', 'Up to date', rendered.diagnostics);
		return;
	}
	setStatus('editing', 'Editing…');
	timer = setTimeout(render, 600);
}

async function render() {
	clearTimeout(timer);
	pending?.abort();
	pending = new AbortController();
	const { signal } = pending;
	const { doc } = editor.state;
	const selected = engine.value;
	setStatus('rendering', 'Rendering…');
	let task;
	try {
		const { bytes, diagnostics } = await runInSandbox(
			doc.toString(),
			selected,
			signal,
		);
		if (signal.aborted) return;
		if (!bytes) {
			setStatus('error', 'Render failed', diagnostics);
			return;
		}
		const { getDocument, GlobalWorkerOptions } = await import('pdfjs-dist');
		if (signal.aborted) return;
		GlobalWorkerOptions.workerSrc = new URL(
			'npm:pdfjs-dist/build/pdf.worker.min.mjs',
			import.meta.url,
		).href;
		const blob = new Blob([bytes], { type: 'application/pdf' });
		task = getDocument({ data: bytes });
		const pdf = await task.promise;
		const number = Math.min(currentPage, pdf.numPages);
		const target = await drawPage(pdf, number);
		if (signal.aborted) return;
		releasePreview();
		rendered = {
			task,
			pdf,
			doc,
			engine: selected,
			diagnostics,
		};
		showPage(target, number);
		openPdf.href = URL.createObjectURL(blob);
		openPdf.hidden = false;
		setStatus('ready', 'Up to date', diagnostics);
	} catch (error) {
		if (!signal.aborted)
			setStatus('error', 'Render failed', {
				errors: [{ code: 'PDF preview', message: error.message }],
				warnings: [],
			});
	} finally {
		if (task && task !== rendered?.task) await task.destroy();
	}
}

form.addEventListener('submit', (event) => {
	event.preventDefault();
	render();
});
engine.addEventListener('change', render);
render();
