import { type DownloadTracker, fetchBytes } from './download.ts';

export async function readLocalFile(url: string | URL) {
	if (!String(url).startsWith('file:') || typeof process === 'undefined')
		return;
	const fs = process.getBuiltinModule?.('node:fs/promises');
	if (fs) return fs.readFile(new URL(url));
}

export async function loadFont(
	source: string | Uint8Array,
	downloads?: DownloadTracker,
) {
	if (typeof source !== 'string') return source;
	const file = await readLocalFile(source);
	if (file) return file;
	return fetchBytes(
		source,
		(status) => `Failed to load font ${source} (${status})`,
		downloads,
	);
}
