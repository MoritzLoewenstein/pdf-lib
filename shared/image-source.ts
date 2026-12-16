import { imageMeta } from 'image-meta';
import { type DownloadTracker, fetchBytes } from './download.ts';

/** Load original bytes; inline SVG conversion and EXIF orientation belong to callers. */
export async function loadImageBytes(
	source: string,
	responseError: (status: number) => string = (status) =>
		`Failed to load PDF image (${status}): ${source}`,
	downloads?: DownloadTracker,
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
	return fetchBytes(source, responseError, downloads);
}

/** Read displayed pixel dimensions without decoding the image. */
export function rasterInfo(bytes: Uint8Array) {
	const { type, width, height, orientation: tag } = imageMeta(bytes);
	if (!type || !height) throw new Error('Invalid image metadata.');
	const format = type === 'jpg' ? 'JPEG' : type.toUpperCase();
	const orientation = format === 'JPEG' && tag && tag <= 8 ? tag : 1;
	return {
		format,
		orientation,
		width: orientation >= 5 ? height : width,
		height: orientation >= 5 ? width : height,
	};
}
