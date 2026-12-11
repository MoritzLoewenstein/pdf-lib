import type * as jspdf from '#jspdf';

export interface PdfTestContext {
	now: Date;
	nowIso: string;
	deterministic: boolean;
}

export interface PdfTestCase {
	name: string;
	description: string;
	build<R extends Renderer>(
		engine: PdfTestEngine<R>,
		renderer: R,
		context?: PdfTestContext,
	): Promise<void> | void;
}

// Cases use only the shared layout API; concrete nodes and renderers stay paired by the caller.
type Node = Pick<jspdf.Node, 'width' | 'totalHeight'>;
type Container = Node & { addNode(node: Node): Container };

export interface Renderer
	extends Pick<
		jspdf.Renderer,
		'contentWidth' | 'toArrayBuffer' | 'toUint8Array'
	> {
	addNode(node: Node): void;
	setHeader(
		node: Node,
		options?: Parameters<jspdf.Renderer['setHeader']>[1],
	): void;
	setFooter(
		node:
			| Node
			| ((context: { pageNumber: number; totalPages: number }) => Node),
		options?: Parameters<jspdf.Renderer['setFooter']>[1],
	): void;
}

type NodeConstructor<
	R,
	Args extends unknown[],
	Result extends Node = Node,
> = new (renderer: R, ...args: Args) => Result;

export interface PdfTestEngine<R extends Renderer = Renderer> {
	Renderer: new (options?: jspdf.RendererOptions) => R;
	Node: NodeConstructor<R, [settings?: jspdf.NodeSettings]>;
	PageBreak: NodeConstructor<R, [settings?: jspdf.PageBreakSettings]>;
	Column: NodeConstructor<R, [settings?: jspdf.ColumnSettings], Container>;
	Row: NodeConstructor<
		R,
		[settings?: ConstructorParameters<typeof jspdf.Row>[1]],
		Container
	>;
	Grid: NodeConstructor<
		R,
		[cells: readonly jspdf.GridCell[], settings: jspdf.GridSettings]
	>;
	Table: NodeConstructor<
		R,
		[cells: readonly jspdf.TableCell[], settings: jspdf.TableSettings]
	>;
	GridCell: typeof jspdf.GridCell;
	TableCell: typeof jspdf.TableCell;
	Text: NodeConstructor<R, [text: string, settings?: jspdf.TextSettings]>;
	Image: NodeConstructor<
		R,
		[source: string, settings?: ConstructorParameters<typeof jspdf.Image>[2]]
	>;
	Delta: NodeConstructor<
		R,
		[
			delta: ConstructorParameters<typeof jspdf.Delta>[1],
			settings?: jspdf.DeltaSettings,
		]
	>;
}
