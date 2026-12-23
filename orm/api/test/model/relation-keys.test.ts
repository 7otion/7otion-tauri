import { describe, expect, test } from 'bun:test';

import { Model } from '../../src/model/model';
import type { Collection } from '../../src/query/collection.svelte';
import { Column } from '../../src/schema/column';
import { OrmBed } from '../harness/orm';

class Country extends Model<typeof Country.schema> {
	static readonly schema = this.define({
		table: 'countries',
		columns: { code: Column.text().oneOf(['US', 'FR']).primary() },
	});
}

class Word extends Model<typeof Word.schema> {
	static readonly schema = this.define({
		table: 'words',
		columns: { word: Column.text().primary() },
	});
}

class Mention extends Model<typeof Mention.schema> {
	static readonly schema = this.define({
		table: 'mentions',
		columns: {
			id: Column.integer().primary().generated(),
			of_kind: Column.text(),
			of: Column.text().nocase(),
		},
	});

	declare target: Country | Word | null;
	declare country: Country | null;
	declare countries: Collection<Country>;

	static readonly relations = {
		target: this.morphTo<Country | Word>({
			typeColumn: 'of_kind',
			keyColumn: 'of',
			types: { country: () => Country, word: () => Word },
		}),
		country: this.belongsTo(() => Country, { foreignKey: 'of' }),
		countries: this.belongsToMany(() => Country, {
			pivot: 'mentioned',
			foreignPivotKey: 'mention_id',
			relatedPivotKey: 'code',
		}),
	};
}

describe('keys that differ from one side of a relation to the other', () => {
	const orm = OrmBed.use();
	const open = async (): Promise<void> => {
		const db = await orm.open();
		await orm.seed(db, [
			'CREATE TABLE countries (code TEXT PRIMARY KEY)',
			'CREATE TABLE words (word TEXT PRIMARY KEY)',
			'CREATE TABLE mentions (id INTEGER PRIMARY KEY, of_kind TEXT, of TEXT COLLATE NOCASE)',
			'CREATE TABLE mentioned (mention_id INTEGER, code TEXT)',
			"INSERT INTO countries VALUES ('US'), ('FR')",
			"INSERT INTO words VALUES ('Ab'), ('ab')",
			`INSERT INTO mentions VALUES
				(1, 'country', 'US'), (2, 'country', 'XX'), (3, 'word', 'Ab'), (4, 'word', 'ab')`,
			"INSERT INTO mentioned VALUES (1, 'US'), (1, 'XX'), (1, 'FR')",
		]);
	};

	test('a key the related column refuses points at no row, and the others load', async () => {
		await open();

		const [first, second] = await Mention.query()
			.where('of_kind', 'country')
			.with('target', 'country', 'countries')
			.orderBy('id')
			.toArray();

		expect((first!.target as Country).code).toBe('US');
		expect(first!.country?.code).toBe('US');
		expect(first!.countries.pluck('code').sort()).toEqual(['FR', 'US']);
		expect([second!.target, second!.country]).toEqual([null, null]);
	});

	test('two keys one side folds and the other tells apart each find their row', async () => {
		await open();

		const mentions = await Mention.query()
			.where('of_kind', 'word')
			.with('target')
			.orderBy('id')
			.toArray();

		expect(mentions.map(({ target }) => (target as Word).word)).toEqual([
			'Ab',
			'ab',
		]);
	});
});
