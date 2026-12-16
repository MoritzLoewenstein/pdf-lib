import { CustomNode as Custom } from './shared/document.ts';
import type { Node } from './shared/nodes.ts';
import { Node as Placement } from './typst/nodes.ts';
import type { Renderer } from './typst/renderer.ts';

export const LayoutNode: typeof Placement<Renderer> = Placement;
export type LayoutNode = Placement<Renderer>;
export class CustomNode extends Custom<LayoutNode> {
	constructor(create: (layout: (node: Node) => LayoutNode) => LayoutNode) {
		super(LayoutNode, create);
	}
}
export { init } from './typst/compiler.ts';
export type { RendererOptions } from './typst/renderer.ts';
export { Renderer } from './typst/renderer.ts';
