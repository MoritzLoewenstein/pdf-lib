const form = document.querySelector('#playground-form');
const engine = document.querySelector('#engine');
const code = document.querySelector('#code');
const runButton = document.querySelector('#run');
const status = document.querySelector('#status');
const preview = document.querySelector('#preview');
const canvas = document.querySelector('#pdf-page');
const openPdf = document.querySelector('#open-pdf');
const pagination = document.querySelector('#pagination');
const previous = document.querySelector('#previous-page');
const next = document.querySelector('#next-page');
const pageNumber = document.querySelector('#page-number');

code.value = `const { Renderer, Column, Text, Grid, GridCell } = pdf;
const doc = new Renderer({ margin: 36 });

doc.addNode(new Column(doc, {
  width: doc.contentWidth,
  padding: 24,
  backgroundColor: '#252d28',
  borderLeft: '5pt solid #a9d4ad',
  borderRadius: 14,
}).addNodes([
  new Text(doc, 'LAYOUT LAB / 01', {
    fontSize: 12, color: '#a9d4ad', marginBottom: 10,
  }),
  new Text(doc, 'Paper, meet the web.', {
    fontSize: 32, fontWeight: 'bold', color: '#ffffff',
  }),
]));

doc.addNode(new Grid(doc, [
  new GridCell([{ text: '01  /  Flexible track', fontWeight: 'bold', color: '#24583c' }]),
  new GridCell([{ text: '02  /  Fixed track', fontWeight: 'bold', color: '#92452b' }]),
], {
  gridTemplateColumns: ['1fr', 140],
  gap: 12,
  marginTop: 18,
  cellBorderWidth: '1px',
  cell: { padding: 14 },
}));

return doc;`;

let pdfDocument;
let pdfTask;
let pdfUrl;
let currentPage = 1;

function runInSandbox(source, selectedEngine) {
	return new Promise((resolve, reject) => {
		const frame = document
			.querySelector('#runner')
			.content.firstElementChild.cloneNode();
		const channel = new MessageChannel();
		const timeout = setTimeout(
			() => finish(reject, new Error('Rendering timed out.')),
			60_000,
		);
		function finish(settle, value) {
			clearTimeout(timeout);
			channel.port1.close();
			frame.remove();
			settle(value);
		}
		channel.port1.onmessage = ({ data }) => {
			if (data?.bytes instanceof ArrayBuffer) finish(resolve, data);
			else
				finish(
					reject,
					new Error(data?.error ?? 'The runner did not return a PDF.'),
				);
		};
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

async function showPage(number) {
	previous.disabled = true;
	next.disabled = true;
	const page = await pdfDocument.getPage(number);
	const viewport = page.getViewport({ scale: 1.6 });
	canvas.width = viewport.width;
	canvas.height = viewport.height;
	await page.render({ canvas, viewport }).promise;
	currentPage = number;
	canvas.hidden = false;
	canvas.setAttribute(
		'aria-label',
		`Rendered PDF, page ${number} of ${pdfDocument.numPages}`,
	);
	pageNumber.textContent = `${number} / ${pdfDocument.numPages}`;
	pagination.hidden = pdfDocument.numPages < 2;
	previous.disabled = number === 1;
	next.disabled = number === pdfDocument.numPages;
}

async function turnPage(offset) {
	if (runButton.disabled || !pdfDocument) return;
	runButton.disabled = true;
	try {
		await showPage(currentPage + offset);
	} catch (error) {
		status.textContent = `Could not show page: ${error.message}`;
	} finally {
		runButton.disabled = false;
	}
}

previous.addEventListener('click', () => turnPage(-1));
next.addEventListener('click', () => turnPage(1));

form.addEventListener('submit', async (event) => {
	event.preventDefault();
	if (runButton.disabled) return;
	const selected = engine.value;
	const label = selected === 'typst' ? 'Typst' : 'jsPDF';
	runButton.disabled = true;
	preview.setAttribute('aria-busy', 'true');
	status.dataset.kind = '';
	status.textContent = `Rendering with ${label}…`;
	try {
		const { bytes, warnings } = await runInSandbox(code.value, selected);
		const { getDocument, GlobalWorkerOptions } = await import('pdfjs-dist');
		GlobalWorkerOptions.workerSrc = new URL(
			'npm:pdfjs-dist/build/pdf.worker.min.mjs',
			import.meta.url,
		).href;
		const blob = new Blob([bytes], { type: 'application/pdf' });
		const task = getDocument({ data: bytes });
		const document = await task.promise.catch(async (error) => {
			await task.destroy();
			throw error;
		});
		await pdfTask?.destroy();
		pdfTask = task;
		pdfDocument = document;
		preview.querySelector('.paper').scrollTop = 0;
		await showPage(1);
		if (pdfUrl) URL.revokeObjectURL(pdfUrl);
		pdfUrl = URL.createObjectURL(blob);
		openPdf.href = pdfUrl;
		openPdf.hidden = false;
		status.textContent = [`Rendered with ${label}.`, ...warnings].join('\n');
	} catch (error) {
		status.dataset.kind = 'error';
		status.textContent = `Could not render with ${label}: ${error.message}`;
	} finally {
		preview.removeAttribute('aria-busy');
		runButton.disabled = false;
	}
});

form.requestSubmit();
