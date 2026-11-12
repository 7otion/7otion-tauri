import { OrmError } from '../errors';

export type OnDelete = 'cascade' | 'nullify' | 'restrict';

const RULES: readonly OnDelete[] = ['cascade', 'nullify', 'restrict'];

export function onDeleteOf(
	declared: OnDelete | undefined,
	owner: string,
): OnDelete | null {
	if (declared === undefined) return null;
	if (RULES.includes(declared)) return declared;
	throw new OrmError(
		`[orm] A relation of ${owner} says onDelete: ${JSON.stringify(declared)}. ` +
			"It takes 'cascade', 'nullify' or 'restrict'.",
	);
}
