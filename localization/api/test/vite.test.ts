import { afterAll, describe, expect, test } from 'bun:test';
import {
	mkdtempSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { writeKeysFromViteConfig } from '../src/keys';
import { localization, writeMessageKeys } from '../src/vite';

const ENGLISH = `[language]
id = "en"
name = "English"
locale = "en"

[menu]
quit = "Quit"
new = "New game"

[story]
saves = { one = "{count} save", other = "{count} saves" }
mirror = { by = "sex", male = "A man", female = "A woman" }
`;

const PLUGIN_SOURCE = fileURLToPath(
	new URL('../src/vite.ts', import.meta.url),
).replaceAll('\\', '/');

const roots: string[] = [];

afterAll(() => {
	for (const root of roots) rmSync(root, { recursive: true, force: true });
});

function project(english = ENGLISH): string {
	const root = mkdtempSync(join(tmpdir(), 'localization-'));
	roots.push(root);
	writeFileSync(join(root, 'en.toml'), english);
	return root;
}

type Hooks = {
	configResolved: (config: { root: string }) => void;
	transform: (code: string, id: string) => { code: string } | null;
	hotUpdate: (update: { file: string }) => void;
};

function hooks(root: string): Hooks {
	const plugin = localization({ english: 'en.toml', keys: 'keys.ts' });
	const own = plugin as unknown as Hooks;
	own.configResolved({ root });
	return own;
}

describe('the key type', () => {
	test('lists every English key, sorted, plurals and selections as one key', () => {
		const root = project();
		writeMessageKeys({ english: 'en.toml', keys: 'keys.ts' }, root);
		expect(readFileSync(join(root, 'keys.ts'), 'utf8')).toBe(
			"export type MessageKey =\n\t| 'menu.new'\n\t| 'menu.quit'\n\t| 'story.mirror'\n\t| 'story.saves';\n",
		);
	});

	test('double quotes on request', () => {
		const root = project();
		writeMessageKeys(
			{ english: 'en.toml', keys: 'keys.ts', quotes: 'double' },
			root,
		);
		expect(readFileSync(join(root, 'keys.ts'), 'utf8')).toContain(
			'| "menu.new"',
		);
	});

	test('a key with a quote or backslash stays valid TypeScript', () => {
		const root = project(
			ENGLISH + `\n[odd]\n"it's" = "x"\n"back\\\\slash" = "y"\n`,
		);
		writeMessageKeys({ english: 'en.toml', keys: 'keys.ts' }, root);
		const source = readFileSync(join(root, 'keys.ts'), 'utf8');
		expect(source).toContain(`| "odd.it's"`);
		expect(source).toContain(`| 'odd.back\\\\slash'`);
	});

	test('an unchanged file is not written again', async () => {
		const root = project();
		const options = { english: 'en.toml', keys: 'keys.ts' };
		writeMessageKeys(options, root);
		const written = statSync(join(root, 'keys.ts')).mtimeMs;
		await Bun.sleep(20);
		writeMessageKeys(options, root);
		expect(statSync(join(root, 'keys.ts')).mtimeMs).toBe(written);
	});
});

describe('the plugin', () => {
	test('turns a .toml import into its data', () => {
		const plugin = hooks(project());
		const result = plugin.transform(ENGLISH, '/x/en.toml');
		const json = result!.code.match(
			/^export default JSON\.parse\((.*)\);$/,
		)![1]!;
		const data = JSON.parse(JSON.parse(json));
		expect(data.menu.quit).toBe('Quit');
		expect(plugin.transform('export {}', '/x/a.ts')).toBeNull();
	});

	test('rewrites the key type when the English file changes, by any path spelling', () => {
		const root = project();
		const plugin = hooks(root);
		writeFileSync(
			join(root, 'en.toml'),
			ENGLISH + '\n[extra]\nnew = "Extra"\n',
		);
		plugin.hotUpdate({ file: join(root, 'en.toml').replaceAll('\\', '/') });
		expect(readFileSync(join(root, 'keys.ts'), 'utf8')).toContain(
			"'extra.new'",
		);
	});

	test('the keys command takes the options from vite.config.ts', async () => {
		const root = project();
		writeFileSync(
			join(root, 'vite.config.ts'),
			`import { localization } from '${PLUGIN_SOURCE}';\nexport default { plugins: [[localization({ english: 'en.toml', keys: 'keys.ts' })]] };\n`,
		);
		await writeKeysFromViteConfig(root);
		expect(readFileSync(join(root, 'keys.ts'), 'utf8')).toContain(
			"| 'menu.quit'",
		);
	});

	test('ignores changes to other files', () => {
		const root = project();
		const plugin = hooks(root);
		plugin.hotUpdate({ file: join(root, 'other.toml') });
		expect(() => statSync(join(root, 'keys.ts'))).toThrow();
	});
});
