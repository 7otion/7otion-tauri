import type { StoredValue } from '../database/statement';

export class SqliteValues {
	static compare(
		a: StoredValue,
		b: StoredValue,
		nocase: boolean,
	): number | undefined {
		if (typeof a === 'number' && typeof b === 'number') {
			return a < b ? -1 : a > b ? 1 : 0;
		}
		if (typeof a === 'string' && typeof b === 'string') {
			return SqliteValues.text(a, b, nocase);
		}
		if (a instanceof Uint8Array && b instanceof Uint8Array) {
			return SqliteValues.bytes(a, b);
		}
		return undefined;
	}

	static order(a: StoredValue, b: StoredValue, nocase: boolean): number {
		const rank = SqliteValues.rank(a) - SqliteValues.rank(b);
		if (rank !== 0) return rank < 0 ? -1 : 1;
		return SqliteValues.compare(a, b, nocase) ?? 0;
	}

	private static rank(value: StoredValue): number {
		if (value === null) return 0;
		if (typeof value === 'number') return 1;
		if (typeof value === 'string') return 2;
		return 3;
	}

	private static text(a: string, b: string, nocase: boolean): number {
		if (nocase) {
			a = SqliteValues.fold(a);
			b = SqliteValues.fold(b);
		}
		if (a === b) return 0;
		const length = Math.min(a.length, b.length);
		for (let at = 0; at < length; at++) {
			const x = a.charCodeAt(at);
			const y = b.charCodeAt(at);
			if (x !== y) {
				return SqliteValues.codePointRank(x) <
					SqliteValues.codePointRank(y)
					? -1
					: 1;
			}
		}
		return a.length < b.length ? -1 : 1;
	}

	private static codePointRank(unit: number): number {
		if (unit >= 0xe000) return unit - 0x800;
		if (unit >= 0xd800) return unit + 0x2000;
		return unit;
	}

	private static fold(text: string): string {
		return text.replace(/[A-Z]/g, letter => letter.toLowerCase());
	}

	private static bytes(a: Uint8Array, b: Uint8Array): number {
		const length = Math.min(a.length, b.length);
		for (let at = 0; at < length; at++) {
			if (a[at] !== b[at]) return a[at]! < b[at]! ? -1 : 1;
		}
		return a.length === b.length ? 0 : a.length < b.length ? -1 : 1;
	}
}
