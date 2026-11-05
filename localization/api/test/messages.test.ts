import { describe, expect, test } from 'bun:test';

import {
	coverage,
	layered,
	readLanguagePack,
	readMessages,
	Translator,
	type LanguagePack,
	type Layer,
} from '../src/messages';

const english = readLanguagePack({
	language: { id: 'en', name: 'English', locale: 'en' },
	menu: { quit: 'Quit', greet: 'Hello, {name}' },
	saves: { one: '{count} save', other: '{count} saves' },
	mirror: {
		by: 'sex',
		male: 'A man looks back at you.',
		female: 'A woman looks back at you.',
	},
	door: {
		by: 'state',
		open: 'The door is open.',
		other: 'The door is shut.',
	},
	price: 'It costs {amount}.',
});

const russian = readLanguagePack({
	language: { id: 'ru', name: 'Русский', locale: 'ru' },
	saves: {
		one: '{count} сохранение',
		few: '{count} сохранения',
		many: '{count} сохранений',
		other: '{count} сохранения',
	},
});

describe('reading', () => {
	test('nested tables become dotted keys', () => {
		expect(english.messages['menu.quit']).toBe('Quit');
	});

	test('a table of plural categories is one plural message', () => {
		expect(english.messages['saves']).toEqual({
			one: '{count} save',
			other: '{count} saves',
		});
	});

	test('a table with `by` is one selection message', () => {
		expect(english.messages['mirror']).toMatchObject({ by: 'sex' });
	});

	test('a file without a valid [language] table is refused', () => {
		expect(() => readLanguagePack({ menu: { quit: 'Quit' } })).toThrow();
		expect(() =>
			readLanguagePack({
				language: { id: 'e n', name: 'English', locale: 'en' },
			}),
		).toThrow();
	});

	test('a layer needs no [language] table', () => {
		expect(readMessages({ extra: { hello: 'Hi' } })).toEqual({
			'extra.hello': 'Hi',
		});
	});
});

describe('translating', () => {
	const translator = new Translator(english, english);

	test('a plain text and a missing key', () => {
		expect(translator.translate('menu.quit')).toBe('Quit');
		expect(translator.translate('menu.nothing')).toBe('menu.nothing');
	});

	test('placeholders, and one left unfilled', () => {
		expect(translator.translate('menu.greet', { name: 'Luna' })).toBe(
			'Hello, Luna',
		);
		expect(translator.translate('menu.greet')).toBe('Hello, {name}');
	});

	test('a null value reads as nothing', () => {
		expect(translator.translate('menu.greet', { name: null })).toBe(
			'Hello, ',
		);
		expect(translator.parts('menu.greet', { name: null })).toEqual([
			{ text: 'Hello, ', name: null },
			{ text: '', name: 'name' },
		]);
	});

	test('numbers are formatted for the locale', () => {
		expect(translator.translate('price', { amount: 1284.5 })).toBe(
			'It costs 1,284.5.',
		);
	});

	test('plurals follow the language rule', () => {
		expect(translator.translate('saves', { count: 1 })).toBe('1 save');
		expect(translator.translate('saves', { count: 3 })).toBe('3 saves');
		const ru = new Translator(russian, english);
		expect(ru.translate('saves', { count: 1 })).toBe('1 сохранение');
		expect(ru.translate('saves', { count: 3 })).toBe('3 сохранения');
		expect(ru.translate('saves', { count: 5 })).toBe('5 сохранений');
	});

	test('a selection picks the form named by its value', () => {
		expect(translator.translate('mirror', { sex: 'female' })).toBe(
			'A woman looks back at you.',
		);
		expect(translator.translate('mirror', { sex: 'male' })).toBe(
			'A man looks back at you.',
		);
	});

	test('a selection falls back to `other`, then to the key', () => {
		expect(translator.translate('door', { state: 'locked' })).toBe(
			'The door is shut.',
		);
		expect(translator.translate('mirror', { sex: 'none' })).toBe('mirror');
	});

	test('a compiled message gives new values each call', () => {
		expect(translator.translate('mirror', { sex: 'female' })).toBe(
			'A woman looks back at you.',
		);
		expect(translator.translate('mirror', { sex: 'male' })).toBe(
			'A man looks back at you.',
		);
	});

	test('a key the language lacks comes from the fallback', () => {
		const ru = new Translator(russian, english);
		expect(ru.translate('menu.quit')).toBe('Quit');
	});

	test('parts split at placeholders and name the values', () => {
		expect(translator.parts('menu.greet', { name: 'Luna' })).toEqual([
			{ text: 'Hello, ', name: null },
			{ text: 'Luna', name: 'name' },
		]);
		expect(translator.parts('mirror', { sex: 'male' })).toEqual([
			{ text: 'A man looks back at you.', name: null },
		]);
	});
});

describe('layers', () => {
	const addition: Layer = { en: { 'menu.quit': 'Leave the city' } };
	const later: Layer = { en: { 'menu.quit': 'Go home' } };
	const translated: Layer = {
		en: { 'menu.quit': 'Leave the city' },
		ru: { 'menu.quit': 'Уйти' },
	};

	test('a layer overrides the keys it has and keeps the rest', () => {
		const pack = layered(english, [addition], 'en');
		const translator = new Translator(pack, pack);
		expect(translator.translate('menu.quit')).toBe('Leave the city');
		expect(translator.translate('menu.greet', { name: 'Luna' })).toBe(
			'Hello, Luna',
		);
	});

	test('a later layer wins', () => {
		expect(
			layered(english, [addition, later], 'en').messages['menu.quit'],
		).toBe('Go home');
	});

	test('a layer in the base language reaches every language', () => {
		expect(layered(russian, [addition], 'en').messages['menu.quit']).toBe(
			'Leave the city',
		);
	});

	test('a layer that has the language itself uses it', () => {
		expect(layered(russian, [translated], 'en').messages['menu.quit']).toBe(
			'Уйти',
		);
	});

	test('the latest layer wins even in another language', () => {
		expect(
			layered(russian, [translated, later], 'en').messages['menu.quit'],
		).toBe('Go home');
	});

	test('a layer with neither language leaves the pack as it is', () => {
		const french: Layer = { fr: { 'menu.quit': 'Quitter' } };
		expect(layered(english, [french], 'en')).toBe(english);
	});

	test('the pack itself is not changed', () => {
		layered(english, [addition], 'en');
		expect(english.messages['menu.quit']).toBe('Quit');
	});
});

describe('coverage', () => {
	test('the share of English keys a language has', () => {
		const half: LanguagePack = {
			language: russian.language,
			messages: Object.fromEntries(
				Object.entries(english.messages).slice(0, 3),
			),
		};
		expect(coverage(english, english)).toBe(1);
		expect(coverage(half, english)).toBe(3 / 6);
	});
});

describe('selection values', () => {
	const translator = new Translator(english, english);

	test('a value naming a built-in object member falls back to `other`', () => {
		for (const state of ['toString', 'constructor', '__proto__', 'by']) {
			expect(translator.translate('door', { state })).toBe(
				'The door is shut.',
			);
			expect(translator.parts('door', { state })).toEqual([
				{ text: 'The door is shut.', name: null },
			]);
		}
	});

	test('without `other`, such a value shows the key in both paths', () => {
		expect(translator.translate('mirror', { sex: 'toString' })).toBe(
			'mirror',
		);
		expect(translator.parts('mirror', { sex: 'by' })).toEqual([
			{ text: 'mirror', name: null },
		]);
	});

	test('a placeholder named like an object member stays unfilled', () => {
		const pack = readLanguagePack({
			language: { id: 'en', name: 'English', locale: 'en' },
			odd: 'Made by {constructor}',
		});
		expect(new Translator(pack, pack).translate('odd')).toBe(
			'Made by {constructor}',
		);
	});
});

describe('reading selections', () => {
	test('a table whose `by` is not a value name is refused', () => {
		expect(() =>
			readMessages({
				sort: { by: 'Sort by', name: 'Name', date: 'Date' },
			}),
		).toThrow('must name a value');
	});

	test('a selection holding a nested table or plural is refused', () => {
		expect(() =>
			readMessages({
				mirror: { by: 'sex', male: 'A man', other: { deep: 'x' } },
			}),
		).toThrow('a selection holds only texts');
		expect(() =>
			readMessages({
				coins: {
					by: 'sex',
					male: { one: '{count} coin', other: '{count} coins' },
				},
			}),
		).toThrow('a selection holds only texts');
	});
});
