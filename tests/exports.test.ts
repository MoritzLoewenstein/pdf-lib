import { createRequire } from 'node:module';
import { expect, expectTypeOf, it } from 'vitest';
import * as shared from '../index.ts';
import * as jspdf from '../jspdf.ts';
import * as typst from '../typst.ts';

it('keeps engine exports separate from the shared document API', () => {
	const names = ['CustomNode', 'LayoutNode', 'Renderer'];
	expect(Object.keys(jspdf).sort()).toEqual(names);
	expect(Object.keys(typst).sort()).toEqual(['Renderer', 'init']);
	for (const name of [...names, 'init'])
		expect(shared).not.toHaveProperty(name);
});

it('blocks deep imports of implementation files', () => {
	const require = createRequire(import.meta.url);
	expect(() =>
		require.resolve('@moritzloewenstein/pdf-lib/dist/shared/document.js'),
	).toThrow(expect.objectContaining({ code: 'ERR_PACKAGE_PATH_NOT_EXPORTED' }));
});

it('exposes readonly settings specific to the authored node', () => {
	expectTypeOf<shared.Paragraph['settings']>().toEqualTypeOf<
		Readonly<shared.ParagraphSettings>
	>();
	expectTypeOf<shared.OrderedList['settings']>().toEqualTypeOf<
		Readonly<shared.ListSettings>
	>();
	expectTypeOf<shared.UnorderedList['settings']>().toEqualTypeOf<
		Readonly<shared.ListSettings>
	>();
	expectTypeOf<shared.PageBreak['settings']>().toEqualTypeOf<
		Readonly<shared.PageBreakSettings>
	>();
	expectTypeOf<shared.Column['children']>().toEqualTypeOf<
		readonly shared.Node[]
	>();
	expectTypeOf<{ settings: shared.NodeSettings }>().not.toExtend<shared.Node>();
	expectTypeOf<typst.Renderer>().not.toHaveProperty('doc');
});
