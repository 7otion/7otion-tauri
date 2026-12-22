/** The kit removes the folders it makes in the system's temp folder, and only those. */

import { describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { CrateProcess } from '../../test-kit/crate-process';
import { TestBed } from '../../test-kit/database';

describe('the folders of a run', () => {
	const bed = TestBed.use();
	let earlier = '';

	test('a test is given a folder of its own', () => {
		earlier = dirname(bed.crate.direct('kept.sqlite').filename);

		expect(existsSync(earlier)).toBe(true);
	});

	test('the folder of the test before is gone when the next begins', () => {
		expect(earlier).not.toBe('');
		expect(existsSync(earlier)).toBe(false);
	});

	test('a harness disposed takes its whole folder with it', async () => {
		const own = new CrateProcess();
		own.reset();
		const file = own.direct('kept.sqlite').filename;
		own.direct('kept.sqlite').run('CREATE TABLE t (x)');

		await own.dispose();
		await own.dispose();

		expect(existsSync(dirname(dirname(file)))).toBe(false);
	});

	test('a harness starting removes the folder of a run that was killed, and no other', async () => {
		const ended = Bun.spawn([process.execPath, '-e', '']);
		await ended.exited;
		const killed = join(tmpdir(), `7otion-tauri-orm-${ended.pid}-killed`);
		const running = join(
			tmpdir(),
			`7otion-tauri-orm-${process.pid}-running`,
		);
		const other = join(tmpdir(), '7otion-tauri-orm-other');
		for (const folder of [killed, running, other])
			mkdirSync(folder, { recursive: true });

		const own = new CrateProcess();
		await own.dispose();

		expect(existsSync(killed)).toBe(false);
		expect(existsSync(running)).toBe(true);
		expect(existsSync(other)).toBe(true);
		for (const folder of [running, other])
			rmSync(folder, { recursive: true, force: true });
	});
});
