import { plugin } from 'bun';
import { afterAll, mock } from 'bun:test';
import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';

import type { InvokeOptions } from '../../../ipc/shim/src/body';
import { crate } from './crate';
import { CrateProcess } from './crate-process';
import './storage';

/** Where the run started: the app's root, whose copies of the shared packages every module is given. */
const ROOT = process.cwd();

/** The library's own directory, whose `node_modules` may hold copies of its own. */
const LIBRARY = resolve(import.meta.dir, '..');

/** Packages that hold state of their own, which a second copy beside the library's code would split. */
export const SHARED = ['svelte', '@tauri-apps/api'] as const;

/** The file `specifier` names from `root`, the app's by default; the specifier itself when `root` has none. */
export function fromRoot(specifier: string, root = ROOT): string {
	try {
		return Bun.resolveSync(specifier, root);
	} catch {
		return specifier;
	}
}

/** What `exports` in a package's `package.json` lets an import name, as subpaths (`''`, `/store`). */
export function subpaths(directory: string): string[] {
	const { exports } = JSON.parse(
		readFileSync(join(directory, 'package.json'), 'utf8'),
	) as { exports?: unknown };
	if (!exports || typeof exports !== 'object') return [''];
	const keys = Object.keys(exports);
	if (!keys.every(key => key.startsWith('.'))) return [''];

	return keys.flatMap(key => {
		if (key === './package.json') return [];
		if (!key.includes('*')) return [key.slice(1)];
		const [before = '', after = ''] = key.slice(1).split('*');
		const folder = join(directory, before);
		if (!existsSync(folder)) return [];
		return readdirSync(folder)
			.filter(name => name.endsWith('.js'))
			.map(name => `${before}${name.slice(0, -'.js'.length)}${after}`);
	});
}

/**
 * The copies of the shared packages in the library's own `node_modules` that differ from the
 * app's, each with the pairs of files (the library's, the app's) one import resolves to.
 */
export function secondCopies(
	root = ROOT,
	library = LIBRARY,
): { directory: string; files: [string, string][] }[] {
	return SHARED.flatMap(name => {
		const own = join(library, 'node_modules', name);
		if (!existsSync(own)) return [];
		const directory = realpathSync(own);
		const files = subpaths(directory).flatMap(subpath => {
			const specifier = `${name}${subpath}`;
			const mine = fromRoot(specifier, library);
			const app = fromRoot(specifier, root);
			if (mine === specifier || app === specifier || mine === app) {
				return [];
			}
			return [[mine, app] as [string, string]];
		});
		return files.length === 0 ? [] : [{ directory, files }];
	});
}

function escaped(path: string): string {
	return path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// Bun resolves a bare import before a plugin's onResolve sees it, so the library's code would load
// its own copies; each entry of them is given the app's module in its place, loaded when first used.
const copies = secondCopies();
for (const { files } of copies) {
	for (const [mine, app] of files) {
		mock.module(mine, () => import(app));
	}
}

const PREFIX = 'plugin:7otion-sqlite|';

/** `invoke` as the kit answers it: the SQLite plugin's commands go to the harness, others to `crate.answer` when set. */
function routed(
	command: string,
	args?: unknown,
	options?: InvokeOptions,
): Promise<unknown> {
	if (crate.answer && !command.startsWith(PREFIX)) {
		return Promise.resolve().then(() =>
			crate.answer!(command, args, options),
		);
	}
	if (!crate.current) {
		return Promise.reject(new Error('No crate is open for this test.'));
	}
	return crate.current.invoke(command, args, options);
}

const { compileModule } = (await import(
	fromRoot('svelte/compiler')
)) as typeof import('svelte/compiler');

const types = new Bun.Transpiler({ loader: 'ts' });
plugin({
	name: '7otion-tauri test kit',
	setup(build) {
		for (const { directory } of copies) {
			build.onLoad(
				{
					filter: new RegExp(
						`^${escaped(directory + sep)}`,
						process.platform === 'win32' ? 'i' : '',
					),
				},
				({ path }) => {
					throw new Error(
						`[test] ${path} is a second copy of a package the app has too, so the run would hold two Svelte runtimes or two Tauri modules. The kit's preload gives the library the app's copy of every entry it knows; this one it missed.`,
					);
				},
			);
		}
		// The webview's globals live on `window`, which a run without a DOM lacks; Tauri's own
		// modules read them from `globalThis` instead, where the kit puts them.
		build.onLoad(
			{
				filter: /[\\/]node_modules[\\/]@tauri-apps[\\/][^\\/]+[\\/].*\.js$/,
			},
			({ path }) => ({
				contents: `const window = globalThis;${readFileSync(path, 'utf8')}`,
				loader: 'js',
			}),
		);
		// Runes are compiled as the app's Vite plugin compiles them. The run needs `--conditions
		// browser`: Svelte's server build runs no effect.
		build.onLoad({ filter: /\.svelte\.ts$/ }, async ({ path }) => {
			const source = types.transformSync(await Bun.file(path).text());
			const { js } = compileModule(source, {
				filename: path,
				generate: 'client',
			});
			return { contents: js.code, loader: 'js' };
		});
	},
});

// Tauri's own mocks fill what the webview would: the IPC, callbacks and events, the main window,
// and asset addresses in the shape of the platform the run is on.
const mocks = (await import(
	fromRoot('@tauri-apps/api/mocks')
)) as typeof import('@tauri-apps/api/mocks');
mocks.mockIPC(routed, { shouldMockEvents: true });
const internals = (
	globalThis as unknown as {
		__TAURI_INTERNALS__: {
			invoke(
				command: string,
				args?: unknown,
				options?: InvokeOptions,
			): Promise<unknown>;
		};
	}
).__TAURI_INTERNALS__;
const mocked = internals.invoke;
internals.invoke = (command, args, options) => {
	// The mock drops the options, and with them the headers.
	if (!command.startsWith('plugin:event|'))
		return routed(command, args, options);
	if (command !== 'plugin:event|unlisten') return mocked(command, args);
	// The mock forgets a listener by `id`, and Tauri names it `eventId`: it would be called on for ever.
	const stopped = args as { eventId: number };
	return mocked(command, { ...stopped, id: stopped.eventId });
};
mocks.mockWindows('main');
mocks.mockConvertFileSrc(
	process.platform === 'win32' ? 'windows' : process.platform,
);
Object.assign(globalThis, { isTauri: true });

// The webview would carry the crate's events to the page.
const { emit } = (await import(
	fromRoot('@tauri-apps/api/event')
)) as typeof import('@tauri-apps/api/event');
CrateProcess.hear = (event, payload) => void emit(event, payload);

/**
 * Gives the app's code and the library's `exports` in place of the same names `specifier`
 * exports, keeping the rest. Call it in the app's preload: a module loaded before takes no
 * export it lacked, so one the module does not have is given with `mock.module` before any import.
 */
export async function replace(
	specifier: string,
	exports: Record<string, unknown>,
): Promise<void> {
	const path = fromRoot(specifier);
	const real = (await import(path)) as Record<string, unknown>;
	mock.module(path, () => ({ ...real, ...exports }));
}

// Runs once, after the last test of the run, whether or not tests failed.
afterAll(() => crate.close());
