import * as nodes from '../../index.ts';

const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor;

window.addEventListener('message', async (event) => {
	const [port] = event.ports;
	if (event.source !== parent || !port || event.data?.type !== 'render') return;
	try {
		const { engine, code } = event.data;
		const backend =
			engine === 'typst'
				? await import('../../typst.ts')
				: await import('../../jspdf.ts');
		const pdf = { ...nodes, ...backend };
		const renderer = await new AsyncFunction('pdf', `"use strict";\n${code}`)(
			pdf,
		);
		if (!(renderer instanceof pdf.Renderer)) {
			throw new Error('Return a Renderer created with the selected engine.');
		}
		const { pdf: bytes, diagnostics } = await renderer.toArrayBuffer();
		port.postMessage({ bytes, diagnostics }, bytes ? [bytes] : []);
	} catch (error) {
		port.postMessage({
			diagnostics: {
				errors: [
					{
						code: error?.name || 'JavaScript error',
						message: String(error?.message ?? error),
					},
				],
				warnings: [],
			},
		});
	}
});
