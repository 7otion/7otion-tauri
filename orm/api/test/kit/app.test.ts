/** An app's tests as `docs/testing.md` sets them up: its own harness binary, migrations, store and command. */

import { invoke } from '@tauri-apps/api/core';
import {
	afterAll,
	afterEach,
	beforeAll,
	describe,
	expect,
	test,
} from 'bun:test';
import { join, resolve } from 'node:path';

import { Column, ConnectionStore, Database, Model } from '../../src/index';
import { crate } from '../../test-kit/crate';
import { CrateProcess } from '../../test-kit/crate-process';
import { fromRoot } from '../../test-kit/preload';

const EXAMPLES = resolve(import.meta.dir, '../../../../target/debug/examples');
const BINARY = join(EXAMPLES, process.platform === 'win32' ? 'app.exe' : 'app');

class Item extends Model<typeof Item.schema> {
	static readonly schema = this.define({
		table: 'items',
		columns: {
			id: Column.integer().primary().generated(),
			name: Column.text(),
		},
	});
}

class Shop extends ConnectionStore {
	readonly items = this.query(() => Item.query().orderBy('name'));
	readonly total = this.counted(() => Item.query());
}

describe('an app’s own harness', () => {
	let app: CrateProcess;
	let database: Database;

	beforeAll(async () => {
		app = new CrateProcess(BINARY);
		app.reset();
		crate.current = app;
		database = new Database({ path: 'shop.sqlite', migrations: 'shop' });
		Model.connect(database);
	});
	afterEach(() => {
		crate.answer = null;
	});
	afterAll(async () => {
		await database.close();
		Model.$default = null;
		crate.current = null;
		await app.dispose();
	});

	test('opens the file under the app’s migrations, and its stores follow what is written', async () => {
		const shop = Shop.get();
		await shop.items.settled();

		await Item.createMany([{ name: 'pear' }, { name: 'apple' }]);

		expect(shop.items.collection.pluck('name')).toEqual(['apple', 'pear']);
		expect(shop.total.current).toBe(2);
	});

	test('a command the app registered is answered by its binary', async () => {
		expect(await invoke<string>('shout', { text: 'hi' })).toBe('HI');
	});

	test('a command the binary does not have is answered by the app’s stand-in', async () => {
		crate.answer = command =>
			command === 'plugin:dialog|open' ? 'C:/picked.mkv' : null;

		expect(await invoke<string>('plugin:dialog|open')).toBe(
			'C:/picked.mkv',
		);
		expect(await Item.query().count()).toBe(2);
	});

	test('the library and the app read one Svelte, the one the run’s root holds', () => {
		expect(fromRoot('svelte')).toBe(
			Bun.resolveSync('svelte', process.cwd()),
		);
		expect(fromRoot('no-such-package')).toBe('no-such-package');
	});
});
