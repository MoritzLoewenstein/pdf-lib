export function exampleFont(file: string) {
	return new URL(`../../tests/fixtures/${file}`, import.meta.url).href;
}
