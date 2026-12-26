import { afterEach, describe, expect, test } from 'bun:test';
import { flushSync } from 'svelte';

import { page } from './harness/page';
import {
	Save,
	settled,
	ShownList,
	type ShownOptions,
} from './harness/shown-list.svelte';

afterEach(() => ShownList.clear());

function virtual(
	keys: string,
	options: Omit<ShownOptions, 'layout' | 'makeRoom' | 'landing'> = {},
): ShownList {
	return new ShownList(keys, {
		virtual: { heightOf: () => 20 },
		...options,
	});
}

describe('a virtual list', () => {
	test('says in which order to show its rows and where the lifted one is', () => {
		const shown = virtual('abcde', { reorder: new Save().run });
		shown.drag('b', 45);

		expect(shown.list.order.join('')).toBe('acdbe');
		expect(shown.list.topOf('b')).toBe(65);
		expect(shown.list.topOf('a')).toBeNull();
	});

	test('its rows are left to the app', () => {
		const shown = virtual('abcde', { reorder: new Save().run });
		shown.drag('b', 45);

		expect(shown.isClean).toBe(true);
	});

	test('goes by the heights and the padding the app gives', () => {
		const shown = virtual('abc', {
			heights: { a: 20, b: 60, c: 20 },
			reorder: new Save().run,
			virtual: {
				heightOf: key => (key === 'b' ? 60 : 20),
				paddingTop: 10,
			},
		});
		shown.drag('c', -500);

		expect(shown.list.topOf('c')).toBe(10);
		expect(shown.list.order.join('')).toBe('cab');
	});

	test('keeps the dropped order until the list has it, whatever it shows on the way', async () => {
		const save = new Save();
		const shown = virtual('abcd', { reorder: save.run });
		shown.drag('a', 45);
		page.release();
		expect(shown.list.topOf('a')).toBeNull();
		expect(shown.list.order.join('')).toBe('bcad');

		shown.keys = [...'bacdn'];
		flushSync();
		expect(shown.list.order.join('')).toBe('bcadn');

		shown.keys = [...'bcad'];
		await save.finish();
		shown.keys = [...'dcba'];
		flushSync();
		expect(shown.list.order.join('')).toBe('dcba');
	});

	test('a row that is gone during a drag is not shown or saved', async () => {
		const save = new Save();
		const shown = virtual('abcd', { reorder: save.run });
		shown.drag('a', 45);
		shown.keys = [...'acd'];
		flushSync();
		expect(shown.list.order.join('')).toBe('cda');

		page.release();
		await settled();
		expect(save.calls).toEqual(['cda']);
	});
});
