/** Load original bytes; inline SVG conversion and EXIF orientation belong to callers. */
export async function loadImageBytes(
	source: string,
	responseError: (status: number) => string = (status) =>
		`Failed to load PDF image (${status}): ${source}`,
): Promise<Uint8Array> {
	if (
		typeof window === 'undefined' &&
		typeof process !== 'undefined' &&
		process.versions?.node &&
		!/^(https?:|data:|blob:)/i.test(source)
	) {
		const { readFile } = await import('node:fs/promises');
		return readFile(/^file:/i.test(source) ? new URL(source) : source);
	}
	const response = await fetch(source);
	if (!response.ok) throw new Error(responseError(response.status));
	return new Uint8Array(await response.arrayBuffer());
}

/** Read encoded pixel dimensions without decoding the image. */
export function rasterInfo(bytes: Uint8Array): {
	width: number;
	height: number;
	format: 'PNG' | 'JPEG';
} {
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	if (
		bytes.length >= 8 &&
		view.getUint32(0) === 0x89504e47 &&
		view.getUint32(4) === 0x0d0a1a0a
	) {
		if (
			bytes.length >= 24 &&
			view.getUint32(8) === 13 &&
			view.getUint32(12) === 0x49484452 // IHDR
		) {
			const width = view.getInt32(16);
			const height = view.getInt32(20);
			if (width > 0 && height > 0) return { width, height, format: 'PNG' };
		}
		throw new Error('Invalid PNG image data.');
	}
	if (bytes[0] !== 0xff || bytes[1] !== 0xd8) {
		throw new Error(
			'Unsupported image format in Node runtime. Only PNG and JPEG are supported.',
		);
	}

	let offset = 2;
	while (bytes[offset] === 0xff) {
		while (bytes[offset] === 0xff) offset++;
		const marker = bytes[offset++];
		if (marker === 0xda || marker === 0xd9 || offset + 2 > bytes.length) break;
		if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
		const size = view.getUint16(offset);
		if (size < 2 || offset + size > bytes.length) break;
		// Start of frame markers exclude Huffman tables, extensions and arithmetic coding.
		if (
			marker >= 0xc0 &&
			marker <= 0xcf &&
			![0xc4, 0xc8, 0xcc].includes(marker)
		) {
			if (size < 8) break;
			const height = view.getUint16(offset + 3);
			const width = view.getUint16(offset + 5);
			if (width > 0 && height > 0) return { width, height, format: 'JPEG' };
			break;
		}
		offset += size;
	}
	throw new Error('Failed to parse JPEG dimensions.');
}
export function cachedImage<T>(
	cache: Map<string, Promise<T>>,
	url: string,
	load: () => Promise<T>,
) {
	const existing = cache.get(url);
	if (existing) return existing;
	const promise = load();
	cache.set(url, promise);
	promise.catch(() => cache.delete(url));
	return promise;
}
