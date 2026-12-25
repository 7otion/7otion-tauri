import { plugin } from 'bun';
import { GlobalWindow } from 'happy-dom';
import { compile, compileModule } from 'svelte/compiler';

const window = new GlobalWindow();
for (const name of Object.getOwnPropertyNames(window)) {
	if (name in globalThis) continue;
	const property = Object.getOwnPropertyDescriptor(window, name)!;
	Object.defineProperty(globalThis, name, property);
}
Object.assign(globalThis, {
	window,
	Event: window.Event,
	CustomEvent: window.CustomEvent,
});

const types = new Bun.Transpiler({ loader: 'ts' });
plugin({
	name: 'svelte',
	setup(build) {
		build.onLoad({ filter: /\.svelte$/ }, async ({ path }) => {
			const { js } = compile(await Bun.file(path).text(), {
				filename: path,
				generate: 'client',
				runes: true,
			});
			return { contents: js.code, loader: 'js' };
		});
		build.onLoad(
			{ filter: /[\\/](src|test)[\\/].*\.svelte\.ts$/ },
			async ({ path }) => {
				const source = await Bun.file(path).text();
				const { js } = compileModule(types.transformSync(source), {
					filename: path,
					generate: 'client',
				});
				return { contents: js.code, loader: 'js' };
			},
		);
	},
});
