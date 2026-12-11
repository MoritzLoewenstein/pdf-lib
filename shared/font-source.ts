export async function readLocalFile(url: string | URL) {
	if (!String(url).startsWith('file:') || typeof process === 'undefined')
		return;
	const fs = process.getBuiltinModule?.('node:fs/promises');
	if (fs) return fs.readFile(new URL(url));
}

export async function loadFont(source: string | Uint8Array) {
	if (typeof source !== 'string') return source;
	const file = await readLocalFile(source);
	if (file) return file;
	const response = await fetch(source);
	if (!response.ok)
		throw new Error(`Failed to load font ${source} (${response.status})`);
	return new Uint8Array(await response.arrayBuffer());
}
