export type PluralForms = Partial<Record<Intl.LDMLPluralRule, string>> & {
	other: string;
};

export type SelectForms = {
	readonly by: string;
	readonly other?: string;
	readonly [form: string]: string | undefined;
};

export type MessageSource = string | PluralForms | SelectForms;
export type Messages = Readonly<Record<string, MessageSource>>;
export type MessageValues = Readonly<Record<string, string | number | null>>;

export type LanguageInfo = {
	id: string;
	name: string;
	locale: string;
};

export type LanguagePack = {
	language: LanguageInfo;
	messages: Messages;
};

export type Layer = Readonly<Record<string, Messages>>;

export type MessagePart = {
	text: string;
	name: string | null;
};

type CompiledMessage = (values: MessageValues) => string;
type ValueFormatter = (value: string | number | null) => string;

const PLURAL_CATEGORIES: readonly string[] = [
	'zero',
	'one',
	'two',
	'few',
	'many',
	'other',
];
const SELECTOR = 'by';
const VALUE_NAME = /^\w+$/;
const PLACEHOLDERS = /\{(\w+)\}/g;
const LANGUAGE_ID = /^[A-Za-z0-9_-]{1,32}$/;

export class Translator {
	readonly #pack: LanguagePack;
	readonly #fallback: LanguagePack;
	readonly #plural: Intl.PluralRules;
	readonly #fallbackPlural: Intl.PluralRules;
	readonly #formatValue: ValueFormatter;
	readonly #compiled = new Map<string, CompiledMessage>();

	constructor(pack: LanguagePack, fallback: LanguagePack) {
		this.#pack = pack;
		this.#fallback = fallback;
		this.#plural = new Intl.PluralRules(pack.language.locale);
		this.#fallbackPlural = new Intl.PluralRules(fallback.language.locale);
		const numbers = new Intl.NumberFormat(pack.language.locale);
		this.#formatValue = value => {
			if (value === null) return '';
			return typeof value === 'number' ? numbers.format(value) : value;
		};
	}

	translate(key: string, values: MessageValues = {}): string {
		let compiled = this.#compiled.get(key);
		if (!compiled) {
			compiled = this.compile(key);
			this.#compiled.set(key, compiled);
		}
		return compiled(values);
	}

	parts(key: string, values: MessageValues = {}): MessagePart[] {
		const [message, plural] = this.resolve(key);
		if (message === undefined) return [{ text: key, name: null }];
		const text = pickText(message, plural, values) ?? key;
		return text
			.split(PLACEHOLDERS)
			.flatMap((piece, index): MessagePart[] => {
				if (index % 2 === 0)
					return piece ? [{ text: piece, name: null }] : [];
				const value = valueOf(values, piece);
				return [
					{
						text:
							value === undefined
								? `{${piece}}`
								: this.#formatValue(value),
						name: piece,
					},
				];
			});
	}

	private compile(key: string): CompiledMessage {
		const [message, plural] = this.resolve(key);
		if (message === undefined) return () => key;
		return compileMessage(key, message, plural, this.#formatValue);
	}

	private resolve(
		key: string,
	): [MessageSource | undefined, Intl.PluralRules] {
		const own = this.#pack.messages[key];
		if (own !== undefined) return [own, this.#plural];
		return [this.#fallback.messages[key], this.#fallbackPlural];
	}
}

export function readLanguagePack(file: unknown): LanguagePack {
	if (!isTable(file))
		throw new Error('[localization] A language file must be a TOML table.');
	const { language, ...rest } = file;
	if (!isTable(language))
		throw new Error(
			'[localization] The language file has no [language] table.',
		);
	const { id, name, locale } = language;
	if (typeof id !== 'string' || !LANGUAGE_ID.test(id))
		throw new Error(
			'[localization] language.id must be 1–32 letters, digits, "-" or "_", such as "ru" or "pt-BR".',
		);
	if (typeof name !== 'string' || !name.trim())
		throw new Error(
			'[localization] language.name must be the language’s own name.',
		);
	if (typeof locale !== 'string' || !isLocale(locale))
		throw new Error(
			'[localization] language.locale must be a locale such as "ru-RU" or "zh-CN".',
		);
	return {
		language: { id, name: name.trim(), locale },
		messages: readMessages(rest),
	};
}

export function readMessages(table: unknown): Messages {
	if (!isTable(table))
		throw new Error('[localization] Messages must be a TOML table.');
	const messages: Record<string, MessageSource> = {};
	flatten(table, '', messages);
	return messages;
}

export function layered(
	pack: LanguagePack,
	layers: readonly Layer[],
	base: string,
): LanguagePack {
	const own = pack.language.id;
	const used = layers.filter(
		layer =>
			layer[own] !== undefined ||
			(own !== base && layer[base] !== undefined),
	);
	if (!used.length) return pack;
	const messages: Record<string, MessageSource> = { ...pack.messages };
	for (const layer of used) {
		if (own !== base) Object.assign(messages, layer[base]);
		Object.assign(messages, layer[own]);
	}
	return { language: pack.language, messages };
}

export function coverage(pack: LanguagePack, english: LanguagePack): number {
	const keys = Object.keys(english.messages);
	if (!keys.length) return 1;
	return keys.filter(key => key in pack.messages).length / keys.length;
}

function compileMessage(
	key: string,
	message: MessageSource,
	plural: Intl.PluralRules,
	formatValue: ValueFormatter,
): CompiledMessage {
	if (typeof message === 'string') return compileText(message, formatValue);
	const forms = new Map<string, CompiledMessage>();
	for (const [form, text] of Object.entries(message))
		if (form !== SELECTOR && text !== undefined)
			forms.set(form, compileText(text, formatValue));
	const other = forms.get('other') ?? (() => key);
	if (isSelect(message)) {
		const by = message.by;
		return values =>
			(forms.get(String(valueOf(values, by))) ?? other)(values);
	}
	return values =>
		(
			forms.get(plural.select(Number(valueOf(values, 'count') ?? 0))) ??
			other
		)(values);
}

function pickText(
	message: MessageSource,
	plural: Intl.PluralRules,
	values: MessageValues,
): string | undefined {
	if (typeof message === 'string') return message;
	const form = isSelect(message)
		? String(valueOf(values, message.by))
		: plural.select(Number(valueOf(values, 'count') ?? 0));
	return formOf(message, form) ?? formOf(message, 'other');
}

function formOf(
	message: PluralForms | SelectForms,
	form: string,
): string | undefined {
	if (form === SELECTOR || !Object.hasOwn(message, form)) return undefined;
	return (message as Record<string, string | undefined>)[form];
}

function valueOf(
	values: MessageValues,
	name: string,
): string | number | null | undefined {
	return Object.hasOwn(values, name) ? values[name] : undefined;
}

function compileText(
	text: string,
	formatValue: ValueFormatter,
): CompiledMessage {
	const parts = text.split(PLACEHOLDERS);
	if (parts.length === 1) return () => text;
	return values => {
		let result = parts[0]!;
		for (let index = 1; index < parts.length; index += 2) {
			const name = parts[index]!;
			const value = valueOf(values, name);
			result +=
				(value === undefined ? `{${name}}` : formatValue(value)) +
				parts[index + 1];
		}
		return result;
	};
}

function flatten(
	table: Readonly<Record<string, unknown>>,
	prefix: string,
	messages: Record<string, MessageSource>,
): void {
	for (const [name, value] of Object.entries(table)) {
		const key = prefix + name;
		if (typeof value === 'string') messages[key] = value;
		else if (isPluralForms(value)) messages[key] = value;
		else if (isTable(value) && typeof value[SELECTOR] === 'string')
			messages[key] = readSelection(key, value);
		else if (isTable(value)) flatten(value, `${key}.`, messages);
	}
}

function isSelect(message: PluralForms | SelectForms): message is SelectForms {
	return SELECTOR in message;
}

function isPluralForms(value: unknown): value is PluralForms {
	return (
		isTable(value) &&
		typeof value.other === 'string' &&
		Object.entries(value).every(
			([category, text]) =>
				PLURAL_CATEGORIES.includes(category) &&
				typeof text === 'string',
		)
	);
}

function readSelection(
	key: string,
	table: Readonly<Record<string, unknown>>,
): SelectForms {
	const by = table[SELECTOR] as string;
	if (!VALUE_NAME.test(by))
		throw new Error(
			`[localization] ${key}: \`by = "${by}"\` must name a value, such as "sex"; a table with \`by\` is a selection.`,
		);
	for (const [form, text] of Object.entries(table))
		if (typeof text !== 'string')
			throw new Error(
				`[localization] ${key}.${form}: a selection holds only texts, one per form.`,
			);
	return table as SelectForms;
}

function isTable(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isLocale(locale: string): boolean {
	try {
		return Intl.getCanonicalLocales(locale).length === 1;
	} catch {
		return false;
	}
}
