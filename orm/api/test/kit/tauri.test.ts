/** What an app's code finds in `@tauri-apps/api` under the kit's preload: Tauri's modules whole, over the harness. */

import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import { Channel, convertFileSrc, invoke, isTauri } from '@tauri-apps/api/core';
import * as dpi from '@tauri-apps/api/dpi';
import { emit, listen } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';

import { crate } from '../../test-kit/crate';
import { TestBed } from '../../test-kit/database';
import { replace } from '../../test-kit/preload';

describe('Tauri’s modules in a test', () => {
	afterEach(() => {
		crate.answer = null;
	});

	test('invoke reaches the app’s stand-in with what it was given', async () => {
		const seen: unknown[] = [];
		crate.answer = (command, args) => {
			seen.push([command, args]);
			return 'answered';
		};

		expect(await invoke<string>('probe', { path: 'a' })).toBe('answered');
		expect(seen).toEqual([['probe', { path: 'a' }]]);
	});

	describe('a command of the harness', () => {
		TestBed.use();

		test('is given raw bytes and headers, and answers raw bytes', async () => {
			const whole = new Uint8Array([9, 0, 200, 255, 9]);
			const answer = await invoke('mark_bytes', whole.subarray(1, 4), {
				headers: { mark: 'A' },
			});
			expect(answer).toBeInstanceOf(ArrayBuffer);
			expect([...new Uint8Array(answer as ArrayBuffer)]).toEqual([
				65, 0, 200, 255,
			]);
		});

		test('is given bytes among its arguments as numbers', async () => {
			const bytes = new Uint8Array([1, 2, 250]);
			expect(await invoke<number>('sum_bytes', { bytes, more: 7 })).toBe(
				260,
			);
		});
	});

	test('a file address has the shape the platform’s webview gives it', () => {
		const expected =
			process.platform === 'win32'
				? 'http://asset.localhost/C%3A%5Cmy%20film.mkv'
				: 'asset://localhost/C%3A%5Cmy%20film.mkv';

		expect(convertFileSrc('C:\\my film.mkv')).toBe(expected);
	});

	test('the app runs in Tauri, in the main window', () => {
		expect(isTauri()).toBe(true);
		expect(getCurrentWindow().label).toBe('main');
	});

	test('a channel is given an id the IPC carries', () => {
		const channel = new Channel<number>();

		expect(JSON.stringify({ channel })).toBe(
			`{"channel":"__CHANNEL__:${channel.id}"}`,
		);
	});

	test('an event emitted reaches who listens', async () => {
		const heard: unknown[] = [];
		const stop = await listen<number>('ticked', event =>
			heard.push(event.payload),
		);

		await emit('ticked', 1);
		await stop();

		expect(heard).toEqual([1]);
	});

	test('a listener that stopped is forgotten', async () => {
		const warned = spyOn(console, 'warn').mockImplementation(() => {});
		try {
			const stop = await listen('ticked', () => {});
			await stop();
			await emit('ticked', 1);
			expect(warned).not.toHaveBeenCalled();
		} finally {
			warned.mockRestore();
		}
	});

	test('an export replaced in the preload is what the app’s code reads, the others kept', async () => {
		const real = { ...dpi };
		class Measured {}

		await replace('@tauri-apps/api/dpi', { LogicalSize: Measured });
		const replaced = await import('@tauri-apps/api/dpi');
		const after = {
			size: replaced.LogicalSize,
			position: replaced.LogicalPosition,
		};
		await replace('@tauri-apps/api/dpi', real);

		expect(after).toEqual({
			size: Measured as never,
			position: real.LogicalPosition,
		});
	});
});
