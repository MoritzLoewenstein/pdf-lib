import { fileURLToPath } from 'node:url';

export function exampleImage(file: string) {
	return fileURLToPath(new URL(`../../images/${file}`, import.meta.url));
}
