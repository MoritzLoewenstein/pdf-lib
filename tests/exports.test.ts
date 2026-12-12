import { expect, it } from 'vitest';
import * as shared from '../index.ts';
import * as jspdf from '../jspdf.ts';
import * as typst from '../typst.ts';

it('keeps engine exports separate from the shared document API', () => {
	const names = ['CustomNode', 'LayoutNode', 'Renderer'];
	for (const engine of [jspdf, typst]) {
		expect(Object.keys(engine).sort()).toEqual(names);
	}
	for (const name of names) expect(shared).not.toHaveProperty(name);
});
