import { afterEach, describe, expect, test } from 'bun:test';

import { Stored, type StoredBackend } from '../../src/store/stored.svelte';
import { storage } from '../../test-kit/storage';
import { State, Watch } from '../../test-kit/watch.svelte';

afterEach(() => {
	storage.clear();
	Stored.backend = Stored.local;
});

/** A backend over a map, noting every call it gets. */
class Rows implements StoredBackend {
	readonly kept = new Map<string, string>();
	readonly calls: string[] = [];

	read(key: string): string | null {
		this.calls.push(`read ${key}`);
		return this.kept.get(key) ?? null;
	}

	write(key: string, raw: string | null): void {
		this.calls.push(`write ${key} ${raw}`);
		if (raw === null) this.kept.delete(key);
		else this.kept.set(key, raw);
	}

	erase(prefix: string): void {
		this.calls.push(`erase ${prefix}`);
		for (const key of [...this.kept.keys()]) {
			if (key.startsWith(prefix)) this.kept.delete(key);
		}
	}
}

describe('a stored value', () => {
	test('starts from the initial value and writes every change as JSON', () => {
		const view = new Stored('view', 'grid');
		expect(view.current).toBe('grid');

		view.current = 'list';
		expect(storage.getItem('view')).toBe('"list"');
	});

	test('tells what reads it', () => {
		const view = new Stored('view', 'grid');
		const shown = new Watch(() => view.current);

		view.current = 'list';

		expect(shown.seen).toEqual(['grid', 'list']);
	});

	test('an effect that assigns it does not come to depend on it', () => {
		const names = new State<string[]>([]);
		const recent = new Stored<string[]>('recent', []);
		const writer = new Watch(() => {
			recent.current = [...names.value];
		});

		names.value = ['a'];

		expect(writer.reruns).toBe(1);
		expect(storage.getItem('recent')).toBe('["a"]');
	});

	test('hands back the value it was given, not a wrapper around it', () => {
		const refs = ['a'];
		const selection = new Stored<string[]>('selection', []);

		selection.current = refs;

		expect(selection.current).toBe(refs);
	});

	test('loads a value written before it was made', () => {
		storage.setItem('count', '7');
		expect(new Stored('count', 0).current).toBe(7);
	});

	test('falls back to the initial value when the stored one is refused or is not JSON', () => {
		storage.setItem('view', '"table"');
		const isView = (value: unknown) => value === 'grid' || value === 'list';
		expect(new Stored('view', 'grid', { validate: isView }).current).toBe(
			'grid',
		);

		storage.setItem('view', 'not json');
		expect(new Stored('view', 'grid').current).toBe('grid');
	});

	test('a write that is no change writes nothing', () => {
		const view = new Stored('view', 'grid');
		storage.setItem('view', 'untouched');

		view.current = 'grid';

		expect(storage.getItem('view')).toBe('untouched');
	});

	test('undefined removes the key', () => {
		const value = new Stored<string | undefined>('value', 'x');
		value.current = undefined;
		expect(storage.getItem('value')).toBeNull();
	});
});

describe('a stored value kept in another backend', () => {
	test('reads, writes and erases through it, and leaves localStorage alone', () => {
		const rows = new Rows();
		Stored.backend = rows;

		const view = new Stored('alpha.view', 'grid');
		view.current = 'list';
		const gone = new Stored<string | undefined>('alpha.gone', 'x');
		gone.current = undefined;
		Stored.erase('alpha.');

		expect(rows.calls).toEqual([
			'read alpha.view',
			'write alpha.view "list"',
			'read alpha.gone',
			'write alpha.gone null',
			'erase alpha.',
		]);
		expect(storage.length).toBe(0);
	});

	test('a value written through one is read back by the next made', () => {
		Stored.backend = new Rows();

		new Stored('count', 0).current = 7;

		expect(new Stored('count', 0).current).toBe(7);
	});

	test('a refused or broken value still falls back to the initial one', () => {
		const rows = new Rows();
		Stored.backend = rows;
		const isView = (value: unknown) => value === 'grid' || value === 'list';

		rows.kept.set('view', '"table"');
		expect(new Stored('view', 'grid', { validate: isView }).current).toBe(
			'grid',
		);
		rows.kept.set('view', 'not json');
		expect(new Stored('view', 'grid').current).toBe('grid');
	});

	test('a value keeps the backend it was made with when another is set', () => {
		const first = new Rows();
		Stored.backend = first;
		const view = new Stored('view', 'grid');

		Stored.backend = new Rows();
		view.current = 'list';

		expect(first.kept.get('view')).toBe('"list"');
	});

	test('a value the backend refused is not held, and is kept when assigned again', () => {
		const rows = new Rows();
		Stored.backend = rows;
		const view = new Stored('view', 'grid');
		rows.write = () => {
			throw new Error('locked');
		};

		expect(() => (view.current = 'list')).toThrow('locked');
		expect(view.current).toBe('grid');

		rows.write = Rows.prototype.write;
		view.current = 'list';
		expect(rows.kept.get('view')).toBe('"list"');
	});

	test('the default is localStorage', () => {
		expect(Stored.backend).toBe(Stored.local);

		new Stored('view', 'grid').current = 'list';

		expect(storage.getItem('view')).toBe('"list"');
	});
});
