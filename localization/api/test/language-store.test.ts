import { afterEach, describe, expect, test } from 'bun:test';
import { flushSync } from 'svelte';

import { LanguageError } from '../src/errors';
import { SYSTEM_LANGUAGE } from '../src/language-store.svelte';
import { installed, resetInstalled } from './harness/installed';
import {
	FreshLanguage,
	MislabelledLanguage,
	RUSSIAN_FILE,
	TestLanguage,
} from './harness/test-language.svelte';
import { Watch } from './harness/watch.svelte';

const GERMAN_FILE = {
	language: { id: 'de', name: 'Deutsch', locale: 'de' },
	menu: { quit: 'Beenden' },
};

const language = TestLanguage.get();

async function settle(): Promise<void> {
	flushSync();
	await new Promise(resolve => setTimeout(resolve, 0));
	flushSync();
}

afterEach(async () => {
	resetInstalled();
	Object.assign(navigator, { languages: ['en-US'] });
	language.layers = [];
	language.errors.length = 0;
	language.choose('en');
	await settle();
});

describe('the language store', () => {
	test('starts in English and sets the document language', async () => {
		await settle();
		expect(language.t('menu.quit')).toBe('Quit');
		expect(language.current.id).toBe('en');
		expect(document.documentElement.lang).toBe('en');
	});

	test('starting in English draws each text once', async () => {
		const fresh = FreshLanguage.get();
		const text = new Watch(() => fresh.t('menu.quit'));
		await settle();
		expect(text.runs).toBe(1);
		text.end();
	});

	test('a built-in choice loads, and its missing keys fall back to English', async () => {
		language.choose('ru');
		await settle();
		expect(language.current.id).toBe('ru');
		expect(language.t('saves', { count: 5 })).toBe('5 сохранений');
		expect(language.t('menu.quit')).toBe('Quit');
		expect(document.documentElement.lang).toBe('ru');
	});

	test('an installed choice loads from the plugin', async () => {
		installed.files = [GERMAN_FILE];
		language.choose('de');
		await settle();
		expect(language.t('menu.quit')).toBe('Beenden');
	});

	test('a missing choice shows English and reports why', async () => {
		language.choose('xx');
		await settle();
		expect(language.current.id).toBe('en');
		const [error] = language.errors;
		expect(error).toBeInstanceOf(LanguageError);
		expect((error as LanguageError).reason).toBe('missing');
	});

	test('a later choice wins over one still loading', async () => {
		language.choose('ru');
		flushSync();
		language.choose('en');
		await settle();
		expect(language.current.id).toBe('en');
	});

	test('a failure of an earlier choice is not reported', async () => {
		language.choose('xx');
		flushSync();
		language.choose('ru');
		await settle();
		expect(language.current.id).toBe('ru');
		expect(language.errors).toEqual([]);
	});

	test('the system choice follows the preferred languages', async () => {
		Object.assign(navigator, { languages: ['ru-RU', 'en'] });
		language.choose(SYSTEM_LANGUAGE);
		await settle();
		expect(language.current.id).toBe('ru');
	});

	test('layers go by source first and language second', async () => {
		language.layers = [{ en: { 'menu.quit': 'Leave the city' } }];
		expect(language.t('menu.quit')).toBe('Leave the city');

		language.choose('ru');
		await settle();
		expect(language.t('menu.quit')).toBe('Leave the city');

		language.layers = [...language.layers, { ru: { 'menu.quit': 'Уйти' } }];
		expect(language.t('menu.quit')).toBe('Уйти');

		language.layers = [
			...language.layers,
			{ en: { 'menu.quit': 'Go home' } },
		];
		expect(language.t('menu.quit')).toBe('Go home');
	});

	test('options list bundled languages first, with coverage', async () => {
		installed.files = [GERMAN_FILE];
		const options = await language.options();
		expect(options.map(option => option.pack.language.id)).toEqual([
			'en',
			'ru',
			'de',
		]);
		expect(options.map(option => option.isBuiltIn)).toEqual([
			true,
			true,
			false,
		]);
		expect(options[2]!.coverage).toBe(1 / 2);
	});

	test('a bundled file must be named by its language id', async () => {
		const mislabelled = MislabelledLanguage.get();
		await settle();
		const error = await mislabelled
			.options()
			.catch((reason: unknown) => reason);
		expect(String(error)).toContain('must be "fr"');
	});
});

describe('installing', () => {
	test('a built-in language is refused', async () => {
		installed.readable['/downloads/ru.toml'] = RUSSIAN_FILE;
		const error = await language
			.install('/downloads/ru.toml')
			.catch((reason: unknown) => reason);
		expect(error).toBeInstanceOf(LanguageError);
		expect((error as LanguageError).reason).toBe('builtIn');
		expect(installed.copied).toEqual([]);
	});

	test('a new language is copied in and listed', async () => {
		installed.readable['/downloads/de.toml'] = GERMAN_FILE;
		const pack = await language.install('/downloads/de.toml');
		expect(pack.language.id).toBe('de');
		expect(installed.copied).toEqual(['/downloads/de.toml']);
		const options = await language.options();
		expect(options.at(-1)!.pack.language.id).toBe('de');
	});

	test('installing the chosen language shows it at once', async () => {
		language.choose('de');
		await settle();
		expect(language.current.id).toBe('en');

		installed.readable['/downloads/de.toml'] = GERMAN_FILE;
		await language.install('/downloads/de.toml');
		await settle();
		expect(language.current.id).toBe('de');
		expect(language.t('menu.quit')).toBe('Beenden');
	});
});
