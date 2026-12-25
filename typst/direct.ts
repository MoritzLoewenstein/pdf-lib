import { convertColor } from '../shared/util.ts';

export function rgba(value: unknown) {
	const [r, g, b, a = 1] = convertColor(value);
	return [r, g, b, a * 255].map(Math.round);
}
