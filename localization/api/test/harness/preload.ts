import { plugin } from 'bun';
import { mock } from 'bun:test';
import { compileModule } from 'svelte/compiler';

import { installed } from './installed';

mock.module('@tauri-apps/api/core', () => ({
	invoke(command: string, args?: { path?: string }): Promise<unknown> {
		const path = args?.path ?? '';
		switch (command) {
			case 'plugin:7otion-localization|list_packs':
				return Promise.resolve(installed.files);
			case 'plugin:7otion-localization|read_pack':
				return path in installed.readable
					? Promise.resolve(installed.readable[path])
					: Promise.reject(`No file at ${path}.`);
			case 'plugin:7otion-localization|install_pack':
				installed.copied.push(path);
				installed.files.push(installed.readable[path]);
				return Promise.resolve();
			default:
				return Promise.reject(new Error(`No mock for ${command}.`));
		}
	},
}));

Object.assign(globalThis, {
	document: { documentElement: { lang: '' } },
	navigator: { languages: ['en-US'] },
});

const SVELTE_IMPORT = /(from\s*|import\s*\(\s*)(['"])(svelte(?:\/[^'"]*)?)\2/g;

function oneSvelte(code: string): string {
	return code.replace(
		SVELTE_IMPORT,
		(_, keyword: string, _quote: string, specifier: string) =>
			keyword +
			JSON.stringify(Bun.resolveSync(specifier, import.meta.dir)),
	);
}

const types = new Bun.Transpiler({ loader: 'ts' });
plugin({
	name: 'svelte modules',
	setup(build) {
		build.onLoad({ filter: /[\\/]src[\\/].*\.ts$/ }, async ({ path }) => {
			const source = await Bun.file(path).text();
			if (!path.endsWith('.svelte.ts'))
				return { contents: oneSvelte(source), loader: 'ts' };
			const { js } = compileModule(types.transformSync(source), {
				filename: path,
				generate: 'client',
			});
			return { contents: oneSvelte(js.code), loader: 'js' };
		});
		build.onLoad(
			{ filter: /[\\/]test[\\/].*\.svelte\.ts$/ },
			async ({ path }) => {
				const { js } = compileModule(
					types.transformSync(await Bun.file(path).text()),
					{ filename: path, generate: 'client' },
				);
				return { contents: oneSvelte(js.code), loader: 'js' };
			},
		);
	},
});
