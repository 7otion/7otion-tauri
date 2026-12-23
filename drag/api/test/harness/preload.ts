import { plugin } from 'bun';
import { compileModule } from 'svelte/compiler';

import { page } from './page';

page.install();

const types = new Bun.Transpiler({ loader: 'ts' });
plugin({
	name: 'svelte modules',
	setup(build) {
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
