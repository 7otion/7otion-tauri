import { describe, expect, test } from 'bun:test';

import { OrmError } from '../../src/errors';
import { Model } from '../../src/model/model';
import { Column } from '../../src/schema/column';
import { OrmBed } from '../harness/orm';
import { rejection } from '../../test-kit/rejection';

const KINDS = ['import', 'compress'] as const;

class Job extends Model<typeof Job.schema> {
	static readonly schema = this.define({
		table: 'jobs',
		columns: {
			id: Column.integer().primary().generated(),
			kind: Column.text().oneOf(KINDS),
			step: Column.integer().oneOf([1, 2]).nullable(),
		},
	});

	static readonly mutators = this.mutate({
		kind: value => value.trim() as (typeof KINDS)[number],
	});
}

const EXTRA = [
	'CREATE TABLE jobs (id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, step INTEGER)',
];

describe('a column that takes only listed values', () => {
	const orm = OrmBed.use();
	const open = async () => {
		const db = await orm.bed.databaseWith(EXTRA);
		Model.connect(db);
		return db;
	};

	test('reads and writes a listed value, and null where the column is nullable', async () => {
		await open();

		const job = await Job.create({ kind: 'import', step: null });
		await job.update({ step: 2 });

		const [read] = await Job.query().toArray();
		expect([read!.kind, read!.step]).toEqual(['import', 2]);
	});

	test('a row holding a value outside the list is refused when read, naming the model, the column and the value', async () => {
		const db = await open();
		await orm.seed(db, ["INSERT INTO jobs (kind) VALUES ('export')"]);

		const error = await rejection(Job.query().toArray());

		expect(error).toBeInstanceOf(OrmError);
		expect(error.message).toBe(
			'[orm] Job.kind holds "export", which is not one of "import", "compress".',
		);
	});

	test('a write of a value outside the list is refused and nothing is written', async () => {
		await open();
		const job = await Job.create({ kind: 'import', step: 1 });
		orm.crate.calls.length = 0;

		const refused = [
			await rejection(Job.create({ kind: 'export' as 'import' })),
			await rejection(job.update({ step: 3 as 1 })),
			await rejection(Job.query().update({ kind: 'export' as 'import' })),
		];

		expect(refused.map(error => error.message)).toEqual([
			'[orm] Job.kind cannot be written as "export", which is not one of "import", "compress".',
			'[orm] Job.step cannot be written as 3, which is not one of 1, 2.',
			'[orm] Job.kind cannot be written as "export", which is not one of "import", "compress".',
		]);
		expect(job.step).toBe(1);
		expect(await Job.query().pluck('kind')).toEqual(['import']);
	});

	test('a mutator runs first, so the value it makes is the one checked', async () => {
		await open();

		const job = await Job.create({ kind: ' compress ' as 'compress' });

		expect(job.kind).toBe('compress');
	});
});
