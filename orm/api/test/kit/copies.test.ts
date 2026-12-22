/** Which copies of the shared packages the kit's preload replaces, over package layouts of a test's own. */

import { afterAll, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { secondCopies, subpaths } from '../../test-kit/preload';

const made = mkdtempSync(join(tmpdir(), '7otion-tauri-kit-copies-'));
afterAll(() => rmSync(made, { recursive: true, force: true }));

function write(path: string, text: string): void {
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, text);
}

/** A project at `name` holding svelte and @tauri-apps/api as packages with `exports` maps. */
function project(name: string): string {
	const root = join(made, name);
	const svelte = join(root, 'node_modules', 'svelte');
	write(
		join(svelte, 'package.json'),
		JSON.stringify({
			name: 'svelte',
			exports: {
				'.': './index.js',
				'./store': { import: './store.js' },
				'./elements': { types: './elements.d.ts' },
				'./package.json': './package.json',
			},
		}),
	);
	write(join(svelte, 'index.js'), 'export const copy = 1;');
	write(join(svelte, 'store.js'), 'export const copy = 1;');
	const tauri = join(root, 'node_modules', '@tauri-apps', 'api');
	write(
		join(tauri, 'package.json'),
		JSON.stringify({
			name: '@tauri-apps/api',
			exports: { '.': './index.js', './*': { import: './*.js' } },
		}),
	);
	for (const file of ['index.js', 'core.js', 'event.js', 'core.d.ts']) {
		write(join(tauri, file), 'export const copy = 1;');
	}
	return root;
}

describe('the copies the library would load beside the app’s', () => {
	const app = project('app');
	const library = project('library');

	test('every entry a package exports is named, a pattern by the files it matches', () => {
		expect(subpaths(join(app, 'node_modules', 'svelte'))).toEqual([
			'',
			'/store',
			'/elements',
		]);
		expect(
			subpaths(join(app, 'node_modules', '@tauri-apps', 'api')).sort(),
		).toEqual(['', '/core', '/event', '/index']);
	});

	test('each entry the library’s copy resolves is paired with the app’s file for it', () => {
		const copies = secondCopies(app, library);

		expect(copies.map(copy => copy.directory)).toEqual([
			join(library, 'node_modules', 'svelte'),
			join(library, 'node_modules', '@tauri-apps', 'api'),
		]);
		const svelte = copies[0]!.files.map(([mine, theirs]) => [
			mine.slice(library.length),
			theirs.slice(app.length),
		]);
		expect(svelte).toEqual([
			[
				join('/node_modules/svelte/index.js'),
				join('/node_modules/svelte/index.js'),
			],
			[
				join('/node_modules/svelte/store.js'),
				join('/node_modules/svelte/store.js'),
			],
		]);
	});

	test('a library without copies of its own, or sharing the app’s, has none to replace', () => {
		expect(secondCopies(app, join(made, 'bare'))).toEqual([]);
		expect(secondCopies(app, app)).toEqual([]);
	});
});
