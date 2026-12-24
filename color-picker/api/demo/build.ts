import { svelte } from '@sveltejs/vite-plugin-svelte';
import { build, type Rolldown } from 'vite';

const OUTPUT_FILE = new URL('../demo.html', import.meta.url);

const [bundle] = (await build({
	configFile: false,
	logLevel: 'warn',
	root: import.meta.dirname,
	plugins: [
		svelte({
			configFile: false,
			compilerOptions: { runes: true, css: 'injected' },
		}),
	],
	resolve: {
		alias: {
			'@7otion-tauri/color-picker': `${import.meta.dirname}/../src/index.ts`,
		},
	},
	build: {
		write: false,
		lib: { entry: 'main.ts', formats: ['iife'], name: 'demo' },
	},
})) as Rolldown.RolldownOutput[];

/** A browser loads no other script for a page opened from the disk, so it is in the page. */
const script = bundle!.output[0].code.replaceAll('</script', '<\\/script');

await Bun.write(
	OUTPUT_FILE,
	`<!doctype html>
<html lang="en">
	<head>
		<meta charset="utf-8" />
		<title>@7otion-tauri/color-picker</title>
	</head>
	<body>
		<script>${script}</script>
	</body>
</html>
`,
);
