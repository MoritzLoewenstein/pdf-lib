/** Section-local functions for repeated layout and paint operations. */
export class LayoutTemplates {
	readonly definitions: string[] = [];
	readonly roundedBorders = new Map<string, string>();
	readonly #names = new Map<string, string>();

	repeat(source: string) {
		return this.#define(source, source, []);
	}

	use(source: string) {
		const args: string[] = [];
		// Only process built-in markup. quoted() encodes embedded quotes as
		// Unicode escapes, so consume whole strings before looking for lengths.
		const body = source.replace(
			/#?"[^"]*"|(?<=width: )\d+(?:\.\d+)?pt|(?<=\.at\()\d+(?=\)\.width)|(?<=pdf-lib-stack\()\d+/g,
			(token) => {
				if (token.startsWith('"')) return token;
				const text = token.startsWith('#');
				args.push(text ? token.slice(1) : token);
				return `${text ? '#' : ''}arg${args.length}`;
			},
		);
		if (!args.length) return source;
		return this.#define(source, body, args);
	}

	#define(source: string, body: string, args: string[]) {
		let name = this.#names.get(body);
		if (name === undefined) {
			// Leave one-off layouts inline rather than defining unused functions.
			this.#names.set(body, '');
			return source;
		}
		if (!name) {
			name = `pdf-lib-layout-${this.definitions.length}`;
			this.#names.set(body, name);
			const params = args.length
				? `(${args.map((_, i) => `arg${i + 1}`).join(',')})`
				: '';
			this.definitions.push(`#let ${name}${params} = [${body}]\n`);
		}
		return args.length ? `#${name}(${args.join(',')})` : `#${name}`;
	}
}
