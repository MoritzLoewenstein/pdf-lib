import type * as jspdf from '#jspdf';

export interface PdfTestContext {
	now: Date;
	nowIso: string;
	deterministic: boolean;
}

export interface PdfTestCase {
	name: string;
	description: string;
	build(
		engine: PdfTestEngine,
		renderer: Renderer,
		context?: PdfTestContext,
	): Promise<void> | void;
}

// Cases use only the shared layout API; concrete nodes and renderers stay paired by the caller.
type Node = Pick<jspdf.Node, 'width' | 'totalHeight'>;
type Container = Node & { addNode(node: Node): Container };

export interface Renderer
	extends Pick<
		jspdf.Renderer,
		'toPDFUnit' | 'save' | 'contentWidth' | 'toArrayBuffer'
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

type NodeConstructor<Args extends unknown[], Result extends Node = Node> = new (
	renderer: Renderer,
	...args: Args
) => Result;

export interface PdfTestEngine {
	Renderer: new (options?: jspdf.RendererOptions) => Renderer;
	Node: NodeConstructor<[settings?: jspdf.NodeSettings]>;
	PageBreak: NodeConstructor<[settings?: jspdf.PageBreakSettings]>;
	Column: NodeConstructor<[settings?: jspdf.ColumnSettings], Container>;
	Row: NodeConstructor<
		[settings?: ConstructorParameters<typeof jspdf.Row>[1]],
		Container
	>;
	Grid: NodeConstructor<
		[cells: readonly jspdf.GridCell[], settings: jspdf.GridSettings]
	>;
	Table: NodeConstructor<
		[cells: readonly jspdf.TableCell[], settings: jspdf.TableSettings]
	>;
	GridCell: typeof jspdf.GridCell;
	TableCell: typeof jspdf.TableCell;
	Text: NodeConstructor<[text: string, settings?: jspdf.TextSettings]>;
	Image: NodeConstructor<
		[source: string, settings?: ConstructorParameters<typeof jspdf.Image>[2]]
	>;
	Delta: NodeConstructor<
		[
			delta: ConstructorParameters<typeof jspdf.Delta>[1],
			settings?: jspdf.DeltaSettings,
		]
	>;
}
