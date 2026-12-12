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
	T extends new (
		...args: never[]
	) => Node,
	Result extends Node = Node,
> = new (...args: ConstructorParameters<T>) => Result;

export interface PdfTestEngine<R extends Renderer = Renderer> {
	Renderer: new (options?: jspdf.RendererOptions) => R;
	Node: NodeConstructor<typeof jspdf.Node>;
	PageBreak: NodeConstructor<typeof jspdf.PageBreak>;
	Column: NodeConstructor<typeof jspdf.Column, Container>;
	Row: NodeConstructor<typeof jspdf.Row, Container>;
	Grid: NodeConstructor<typeof jspdf.Grid>;
	Table: NodeConstructor<typeof jspdf.Table>;
	GridCell: typeof jspdf.GridCell;
	TableCell: typeof jspdf.TableCell;
	Text: NodeConstructor<typeof jspdf.Text>;
	Image: NodeConstructor<typeof jspdf.Image>;
	Delta: NodeConstructor<typeof jspdf.Delta>;
}
