import { afterEach, beforeEach, describe, expect, test } from 'bun:test';

import { Statement } from '../../src/database/statement';
import { Model } from '../../src/model/model';
import { Column } from '../../src/schema/column';
import { Watch } from '../../test-kit/watch.svelte';
import { Held } from '../harness/held';
import { User } from '../harness/models';
import { OrmBed } from '../harness/orm';

interface Item {
	name: string;
	meta?: { note: string };
}

class Board extends Model<typeof Board.schema> {
	static readonly schema = this.define({
		table: 'boards_json',
		columns: {
			id: Column.integer().primary().generated(),
			items: Column.json<Item[]>(),
		},
	});
}

const BOARDS =
	'CREATE TABLE boards_json (id INTEGER PRIMARY KEY, items TEXT NOT NULL)';

const names = (board: Board) => board.items.map(item => item.name);

describe('JSON on a draft', () => {
	const orm = OrmBed.use();
	let held: Held | null = null;
	beforeEach(async () => {
		const db = await orm.open();
		await db.run(new Statement(BOARDS));
	});
	afterEach(() => {
		held?.restore();
		held = null;
	});

	describe('built from what the model shows, which is frozen', () => {
		test('an array spread into a new one can be read and edited within', async () => {
			const board = await Board.create({
				items: [{ name: 'a', meta: { note: 'n' } }],
			});
			const draft = board.draft();

			draft.items = [...board.items, { name: 'b' }];
			expect(draft.items[0]!.meta!.note).toBe('n');
			draft.items[0]!.name = 'z';
			await board.save();

			expect(names(board)).toEqual(['z', 'b']);
		});

		test('an element put back into the draft’s own array can be edited', async () => {
			const board = await Board.create({ items: [{ name: 'a' }] });
			const draft = board.draft();

			draft.items.push(board.items[0]!);
			draft.items[1]!.name = 'b';
			await board.save();

			expect(names(board)).toEqual(['a', 'b']);
		});
	});

	test('edited in place and back again is no edit, and follows the next write', async () => {
		const board = await Board.create({ items: [{ name: 'a' }] });
		const draft = board.draft();

		draft.items[0]!.name = 'z';
		draft.items[0]!.name = 'a';
		expect(board.isDirty).toBe(false);
		await Board.query().update({ items: [{ name: 'c' }] });

		expect(board.isDirty).toBe(false);
		expect(draft.items[0]!.name).toBe('c');
	});

	describe('kept by the app over a save', () => {
		test('still edits the draft', async () => {
			const board = await Board.create({ items: [{ name: 'a' }] });
			const { items } = board.draft();

			items.push({ name: 'b' });
			await board.save();
			expect(board.isDirty).toBe(false);
			items.push({ name: 'c' });
			expect(board.isDirty).toBe(true);
			await board.save();

			expect(names(board)).toEqual(['a', 'b', 'c']);
		});

		test('still edits the draft after the row was read again', async () => {
			const board = await Board.create({ items: [{ name: 'a' }] });
			const { items } = board.draft();

			await Board.find(board.id);
			items[0]!.name = 'z';

			expect(board.getDirty()).toEqual(['items']);
		});

		test('keeps what is typed between the save landing and its settling', async () => {
			const user = await User.create({
				name: 'Ann',
				settings: { theme: 'l', tags: [] },
			});
			const settings = user.draft().settings!;
			settings.theme = 'li';
			// A list being read keeps the settling waiting.
			held = new Held(orm.crate, sql => sql.startsWith('SELECT'));
			const listing = User.query().where('age', 1).get();
			await held.reached(1);
			const landed = held.answered(sql => sql.startsWith('UPDATE'));

			const saving = user.save();
			await landed;
			await Bun.sleep(10);
			settings.theme = 'light';
			held.release();
			await Promise.all([saving, listing]);

			expect(user.settings!.theme).toBe('li');
			expect(user.draft().settings!.theme).toBe('light');
		});

		test('a value another write changed gives way to it', async () => {
			const board = await Board.create({ items: [{ name: 'a' }] });
			board.draft().items.push({ name: 'b' });
			await board.save();

			await Board.query().update({ items: [{ name: 'c' }] });

			expect(board.draft().items.map(item => item.name)).toEqual(['c']);
			expect(board.isDirty).toBe(false);
		});
	});

	describe('its elements', () => {
		const abc = () =>
			Board.create({
				items: [{ name: 'a' }, { name: 'b' }, { name: 'c' }],
			});

		test('are found and removed by the element read before', async () => {
			const board = await abc();
			const draft = board.draft();
			const [first, second] = draft.items;

			draft.items.splice(draft.items.indexOf(second!), 1);
			expect(draft.items.map(item => item.name)).toEqual(['a', 'c']);
			draft.items = draft.items.filter(item => item !== first);
			await board.save();

			expect(names(board)).toEqual(['c']);
		});

		test('stay the same ones moved about, and edit the draft from their new place', async () => {
			const board = await abc();
			const draft = board.draft();
			const first = draft.items[0]!;

			for (let move = 0; move < 12; move++) {
				draft.items.push(draft.items.shift()!);
				draft.items = [...draft.items];
			}
			expect(draft.items[0]).toBe(first);
			first.name = 'z';
			await board.save();

			expect(names(board)).toEqual(['z', 'b', 'c']);
		});

		test('show an edit to what holds one, or only lists its keys', async () => {
			const board = await abc();
			const item = board.draft().items[0]!;
			const shown = new Watch(() => item.name);
			const keys = new Watch(() => Object.keys(item));
			const hasMeta = new Watch(() => 'meta' in item);

			item.name = 'z';
			item.meta = { note: 'n' };

			expect(shown.last).toBe('z');
			expect(keys.last).toEqual(['name', 'meta']);
			expect(hasMeta.last).toBe(true);
			for (const watch of [shown, keys, hasMeta]) watch.stop();
		});
	});

	describe('is the draft’s own', () => {
		test('when it came from another draft', async () => {
			const one = await Board.create({ items: [{ name: 'a' }] });
			const other = await Board.create({ items: [] });

			other.draft().items = one.draft().items;
			other.draft().items.push({ name: 'b' });
			other.draft().items[0]!.name = 'z';

			expect(one.isDirty).toBe(false);
			expect(one.draft().items).toEqual([{ name: 'a' }]);
		});

		test('when two new models were given one object', () => {
			const DEFAULTS = { items: [{ name: 'a' }] };
			const one = new Board().fill(DEFAULTS);
			const other = new Board().fill(DEFAULTS);

			one.draft().items[0]!.name = 'z';

			expect(other.draft().items[0]!.name).toBe('a');
			expect(DEFAULTS.items[0]!.name).toBe('a');
		});

		test('when an object put inside is edited after', async () => {
			const board = await Board.create({ items: [] });
			const form = { name: 'a' };

			board.draft().items.push(form);
			form.name = '';

			expect(board.draft().items[0]!.name).toBe('a');
		});
	});
});
