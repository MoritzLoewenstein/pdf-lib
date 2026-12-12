import { Node as LayoutNode } from './jspdf/Node.ts';
import { CustomNode as Custom } from './shared/document.ts';
import type { Node } from './shared/nodes.ts';

export { LayoutNode };
export class CustomNode extends Custom<LayoutNode> {
	constructor(create: (layout: (node: Node) => LayoutNode) => LayoutNode) {
		super(LayoutNode, create);
	}
}
export type { RendererOptions } from './jspdf/Renderer.ts';
export { Renderer } from './jspdf/Renderer.ts';
