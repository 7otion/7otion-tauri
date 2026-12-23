import { svelte } from '@sveltejs/vite-plugin-svelte';
import { defineConfig } from 'vite';

export default defineConfig({
	plugins: [svelte({ configFile: false, compilerOptions: { runes: true } })],
	resolve: {
		alias: {
			'@7otion-tauri/drag': new URL('../src/index.ts', import.meta.url)
				.pathname,
		},
	},
	clearScreen: false,
	server: { port: 2230, strictPort: true, fs: { allow: ['..'] } },
});
