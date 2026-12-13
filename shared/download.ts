import type { RendererOptions } from './renderer.ts';

export function cachedResource<T>(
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

export function isRemote(source: string) {
	if (/^[a-z][\w+.-]*:/i.test(source)) return /^https?:/i.test(source);
	return /^https?:$/.test(globalThis.location?.protocol);
}

/** Count HTTP attempts and the union of their active intervals, including body reads. */
export class DownloadTracker {
	#state = { active: 0, start: 0, elapsed: 0, count: 0 };
	readonly fetch: RendererOptions['fetch'];

	constructor(fetch?: RendererOptions['fetch']) {
		this.fetch = fetch;
	}

	reset() {
		// In-flight requests from a failed render still finish against the old state.
		this.#state = { active: 0, start: 0, elapsed: 0, count: 0 };
	}

	get count() {
		return this.#state.count;
	}

	get durationMs() {
		const { elapsed, active, start } = this.#state;
		return elapsed + (active ? performance.now() - start : 0);
	}

	start() {
		const state = this.#state;
		state.count++;
		if (state.active++ === 0) state.start = performance.now();
		return () => {
			if (--state.active === 0)
				state.elapsed += performance.now() - state.start;
		};
	}
}

export async function fetchBytes(
	source: string,
	responseError: (status: number) => string,
	downloads?: DownloadTracker,
): Promise<Uint8Array> {
	const remote = isRemote(source) ? downloads : undefined;
	const request = remote?.fetch ?? globalThis.fetch;
	const finish = remote?.start();
	try {
		const response = await request(source);
		if (!response.ok) throw new Error(responseError(response.status));
		return new Uint8Array(await response.arrayBuffer());
	} finally {
		finish?.();
	}
}
