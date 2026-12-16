import { build } from 'vite';

await build({
	configFile: false,
	build: {
		outDir: process.argv[2],
		emptyOutDir: false,
		lib: {
			entry: 'src/highlight.js',
			formats: ['es'],
			fileName: () => 'highlight.js',
		},
	},
});
