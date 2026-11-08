import { Database } from 'bun:sqlite';
import { describe, expect, test } from 'bun:test';

import type { StoredValue, Value } from '../../src/database/statement';
import {
	Conditions,
	type CellReader,
	type CompareOperator,
} from '../../src/sql/conditions';
import { SelectBuilder } from '../../src/sql/select';

type Row = Record<string, StoredValue>;
type Kind = 'integer' | 'real' | 'text' | 'blob';

const COLUMNS: Record<string, Kind> = {
	i: 'integer',
	r: 'real',
	t: 'text',
	n: 'text',
	b: 'blob',
};

const POOLS: Record<Kind, readonly StoredValue[]> = {
	integer: [-2, -1, 0, 1, 2, 3, 9007199254740991],
	real: [-1.5, 0, 0.5, 1, 2, 2.5],
	text: [
		'',
		'a',
		'A',
		'ab',
		'aB',
		'b',
		'B',
		'Z',
		'z',
		'é',
		'É',
		'\u{1F600}',
		'',
		'�',
		'a\u0000b',
	],
	blob: [
		new Uint8Array([]),
		new Uint8Array([1]),
		new Uint8Array([1, 2]),
		new Uint8Array([2]),
		new Uint8Array([255]),
	],
};

const OPERATORS: readonly CompareOperator[] = [
	'=',
	'!=',
	'<>',
	'<',
	'<=',
	'>',
	'>=',
	'LIKE',
];

function random(seed: number): () => number {
	let state = seed >>> 0;
	return () => {
		state = (state * 1664525 + 1013904223) >>> 0;
		return state / 0x100000000;
	};
}

class Generator {
	constructor(private readonly next: () => number) {}

	pick<T>(items: readonly T[]): T {
		return items[Math.floor(this.next() * items.length)]!;
	}

	chance(odds: number): boolean {
		return this.next() < odds;
	}

	column(): string {
		const name = this.pick(Object.keys(COLUMNS));
		return this.chance(0.5) ? `t.${name}` : name;
	}

	value(column: string, nulls = 0.15, strange = 0.1): StoredValue {
		if (this.chance(nulls)) return null;
		const kind = COLUMNS[column.replace('t.', '')]!;
		const pool = this.chance(strange)
			? POOLS[this.pick(Object.keys(POOLS) as Kind[])]
			: POOLS[kind];
		return this.pick(pool);
	}

	row(id: number): Row {
		const row: Row = { id };
		for (const column of Object.keys(COLUMNS)) {
			row[column] = this.value(column, 0.2, 0);
		}
		return row;
	}

	conditions(depth: number): Conditions {
		let conditions = Conditions.none;
		const count = 1 + Math.floor(this.next() * 3);
		for (let index = 0; index < count; index++) {
			conditions = this.clause(conditions, depth);
		}
		return conditions;
	}

	private clause(conditions: Conditions, depth: number): Conditions {
		const or = this.chance(0.35);
		const not = this.chance(0.25);
		const column = this.column();
		const roll = this.next();

		if (roll < 0.12 && depth > 0) {
			const inner = this.chance(0.15)
				? (group: Conditions) => group
				: () => this.conditions(depth - 1);
			return or
				? not
					? conditions.orWhereNot(inner)
					: conditions.orWhere(inner)
				: not
					? conditions.whereNot(inner)
					: conditions.where(inner);
		}
		if (roll < 0.3) {
			const values = Array.from(
				{ length: Math.floor(this.next() * 4) },
				() => this.value(column) as Value,
			);
			if (or) {
				return not
					? conditions.orWhereNotIn(column, values)
					: conditions.orWhereIn(column, values);
			}
			return not
				? conditions.whereNotIn(column, values)
				: conditions.whereIn(column, values);
		}
		if (roll < 0.4) {
			if (or) {
				return not
					? conditions.orWhereNotNull(column)
					: conditions.orWhereNull(column);
			}
			return not
				? conditions.whereNotNull(column)
				: conditions.whereNull(column);
		}
		if (roll < 0.47) {
			const tuples = Array.from(
				{ length: Math.floor(this.next() * 3) },
				() => [this.value('i'), this.value('n')] as Value[],
			);
			return conditions.whereTuplesIn(['i', 't.n'], tuples);
		}

		const operator = this.pick(OPERATORS);
		const value = this.value(
			column,
			operator === '=' || operator === '!=' ? 0.15 : 0,
		);
		if (value === null || operator === 'LIKE') {
			const equality = this.chance(0.5) ? '=' : '!=';
			return or
				? not
					? conditions.orWhereNot(column, equality, value as Value)
					: conditions.orWhere(column, equality, value as Value)
				: not
					? conditions.whereNot(column, equality, value as Value)
					: conditions.where(column, equality, value as Value);
		}
		return or
			? not
				? conditions.orWhereNot(column, operator, value as Value)
				: conditions.orWhere(column, operator, value as Value)
			: not
				? conditions.whereNot(column, operator, value as Value)
				: conditions.where(column, operator, value as Value);
	}
}

function cells(row: Row): CellReader {
	return column => {
		const name = column.startsWith('t.') ? column.slice(2) : column;
		if (!(name in COLUMNS)) return undefined;
		return { value: row[name]!, nocase: name === 'n' };
	};
}

function table(rows: readonly Row[]): Database {
	const db = new Database(':memory:');
	db.run(
		'CREATE TABLE t (id INTEGER PRIMARY KEY, i INTEGER, r REAL, t TEXT, n TEXT COLLATE NOCASE, b BLOB) STRICT',
	);
	const insert = db.prepare(
		'INSERT INTO t (id, i, r, t, n, b) VALUES (?, ?, ?, ?, ?, ?)',
	);
	for (const row of rows) {
		insert.run(
			row.id as number,
			row.i as number,
			row.r as number,
			row.t as string,
			row.n as string,
			row.b as Uint8Array,
		);
	}
	return db;
}

function ids(db: Database, builder: SelectBuilder): number[] {
	const { sql, params } = builder.select('id').toStatement();
	return db
		.query(sql)
		.all(...(params as never[]))
		.map(row => (row as { id: number }).id);
}

for (const seed of [7, 99, 5555])
	describe(`the judge decides as SQLite does, seed ${seed}`, () => {
		const generate = new Generator(random(seed));
		const rows = Array.from({ length: 48 }, (_, index) =>
			generate.row(index + 1),
		);
		const db = table(rows);

		test('every condition it decides, on every row', () => {
			let decided = 0;
			let undecided = 0;
			for (let round = 0; round < 4000; round++) {
				const conditions = generate.conditions(3);
				const builder = SelectBuilder.from('t').matching(conditions);
				const matching = new Set(ids(db, builder));
				for (const row of rows) {
					const truth = builder.judge(cells(row));
					if (truth === undefined) {
						undecided++;
						continue;
					}
					decided++;
					const judged = truth === true;
					if (judged !== matching.has(row.id as number)) {
						throw new Error(
							`judged ${String(truth)} for row ${JSON.stringify(row, (_, v) => (v instanceof Uint8Array ? [...v] : v))} ` +
								`on ${builder.toStatement().sql} with ${JSON.stringify(builder.toStatement().params, (_, v) => (v instanceof Uint8Array ? [...v] : v))}`,
						);
					}
				}
			}
			expect(decided).toBeGreaterThan(undecided);
		});

		test('every order it decides', () => {
			for (let round = 0; round < 1000; round++) {
				let builder = SelectBuilder.from('t');
				const count = 1 + Math.floor(generate.pick([0, 1, 2]));
				for (let index = 0; index < count; index++) {
					builder = builder.orderBy(
						generate.column(),
						generate.chance(0.5) ? 'asc' : 'desc',
					);
				}
				builder = builder.orderBy('id', 'asc');
				const sorted = [...rows].sort((a, b) =>
					builder.order(cells(a), cells(b))!,
				);
				expect(sorted.map(row => row.id)).toEqual(ids(db, builder));
			}
		});
	});
