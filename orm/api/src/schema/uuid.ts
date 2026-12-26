import { OrmError } from '../errors';

declare const uuidBrand: unique symbol;

/** A string at run time, so `===`, a `Map` and `{#each}` tell two apart by what they hold. */
export type Uuid = string & { readonly [uuidBrand]: true };

const FORM = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const MAX_COUNT = 0xfff;

let lastMs = 0;
/** How many were made in `lastMs` before. */
let count = 0;

export const Uuid = {
	/** Version 7: it begins with the time, so later ones sort after earlier ones and go to the end of an index. */
	create(): Uuid {
		const now = Date.now();
		if (now > lastMs) {
			lastMs = now;
			count = 0;
		} else if (count < MAX_COUNT) {
			count += 1;
		} else {
			lastMs += 1;
			count = 0;
		}
		// Not `crypto.randomUUID`, which only a page served securely has.
		const random = crypto.getRandomValues(new Uint8Array(8));
		random[0] = (random[0]! & 0x3f) | 0x80;
		const time = hex(lastMs, 12);
		const tail = [...random].map(byte => hex(byte, 2)).join('');
		return [
			time.slice(0, 8),
			time.slice(8),
			`7${hex(count, 3)}`,
			tail.slice(0, 4),
			tail.slice(4),
		].join('-') as Uuid;
	},

	is(value: unknown): value is Uuid {
		return typeof value === 'string' && FORM.test(value);
	},

	/** For text from outside the database, in capitals or not. */
	parse(text: string): Uuid {
		const uuid = text.toLowerCase();
		if (Uuid.is(uuid)) return uuid;
		throw new OrmError(
			`[orm] ${JSON.stringify(text)} is not a UUID, which looks like ` +
				'01890a5d-ac96-774b-bcce-b302099a8057.',
		);
	},
};

function hex(value: number, digits: number): string {
	return value.toString(16).padStart(digits, '0');
}
