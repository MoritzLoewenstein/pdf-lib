import { yogaWasmBase64 } from './wasm.ts';

interface YogaExports {
	memory: WebAssembly.Memory;
	_initialize(): void;
	row_items(count: number): number;
	free_row_items(items: number): void;
	layout_row(
		items: number,
		count: number,
		width: number,
		gap: number,
		spaceBetween: number,
		wrap: number,
	): void;
	grid_buffer(count: number): number;
	free_grid_buffer(buffer: number): void;
	layout_grid(
		buffer: number,
		columns: number,
		rows: number,
		count: number,
		width: number,
		columnGap: number,
		rowGap: number,
	): void;
}

let yoga: YogaExports | undefined;

function instantiateYoga(): YogaExports {
	const bytes = Uint8Array.from(atob(yogaWasmBase64), (c) => c.charCodeAt(0));
	const module = new WebAssembly.Module(bytes);
	// The standalone Emscripten reactor only uses stdio for diagnostics.
	const instance = new WebAssembly.Instance(module, {
		// There are no persistent JS views that need to be refreshed.
		env: { emscripten_notify_memory_growth: () => {} },
		wasi_snapshot_preview1: {
			fd_write(fd: number, iovs: number, count: number, written: number) {
				if (fd !== 1 && fd !== 2) return 8; // EBADF
				const buffer = exports.memory.buffer;
				const view = new DataView(buffer);
				const decoder = new TextDecoder();
				let size = 0;
				let message = '';
				for (let i = 0; i < count; i++) {
					const address = view.getUint32(iovs + i * 8, true);
					const length = view.getUint32(iovs + i * 8 + 4, true);
					size += length;
					message += decoder.decode(new Uint8Array(buffer, address, length), {
						stream: true,
					});
				}
				console.error(message + decoder.decode());
				view.setUint32(written, size, true);
				return 0;
			},
			fd_close: () => 8, // EBADF
			fd_seek: () => 70, // ESPIPE
		},
	});
	const exports = instance.exports as unknown as YogaExports;
	exports._initialize();
	return exports;
}

/** Compute horizontal offsets and flex line indices in design units. */
export function layoutRow(
	width: number,
	gap: number,
	spaceBetween: boolean,
	wrap: boolean,
	widths: number[],
): { left: number; line: number }[] {
	if (widths.length === 0) return [];
	yoga ??= instantiateYoga();
	const items = yoga.row_items(widths.length);
	try {
		const input = new DataView(yoga.memory.buffer, items, widths.length * 8);
		for (const [index, childWidth] of widths.entries()) {
			input.setFloat32(index * 8, Math.max(0, childWidth), true);
		}
		yoga.layout_row(
			items,
			widths.length,
			Math.max(0, width),
			Math.max(0, gap),
			Number(spaceBetween),
			Number(wrap),
		);
		// Yoga allocations can grow memory, invalidating the input view.
		const output = new DataView(yoga.memory.buffer, items, widths.length * 8);
		return widths.map((_, index) => ({
			left: output.getFloat32(index * 8, true),
			line: output.getUint32(index * 8 + 4, true),
		}));
	} finally {
		yoga.free_row_items(items);
	}
}

/** Lay out a complete rectangular grid with already-normalized point lengths. */
export function layoutGrid(
	width: number,
	columns: readonly (number | { fr: number })[],
	rows: readonly (number | 'auto')[],
	columnGap: number,
	rowGap: number,
	cells: readonly { height: number; colSpan: number }[],
): { left: number; top: number; width: number; height: number }[] {
	const cellStart = columns.length + rows.length;
	const count = cellStart + cells.length * 4;
	yoga ??= instantiateYoga();
	const buffer = yoga.grid_buffer(count);
	try {
		const input = new Float32Array(yoga.memory.buffer, buffer, count);
		for (const [index, track] of columns.entries()) {
			input[index] = typeof track === 'number' ? track : -track.fr;
		}
		for (const [index, track] of rows.entries()) {
			input[columns.length + index] = track === 'auto' ? Number.NaN : track;
		}
		for (const [index, { height, colSpan }] of cells.entries()) {
			input[cellStart + index * 4] = height;
			input[cellStart + index * 4 + 1] = colSpan;
		}
		yoga.layout_grid(
			buffer,
			columns.length,
			rows.length,
			cells.length,
			width,
			columnGap,
			rowGap,
		);
		const output = new Float32Array(yoga.memory.buffer, buffer, count);
		return cells.map((_, index) => {
			const offset = cellStart + index * 4;
			return {
				left: output[offset],
				top: output[offset + 1],
				width: output[offset + 2],
				height: output[offset + 3],
			};
		});
	} finally {
		yoga.free_grid_buffer(buffer);
	}
}
