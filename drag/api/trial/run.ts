// Drags at random in a hidden browser, Edge or Chrome, or the one BROWSER has the path of.
// `bun run trial`, or `bun run trial sorting` for one of them.
import { $, file, spawn } from 'bun';
import { createServer, type Plugin } from 'vite';

import config from '../demo/vite.config';

type Report = { name: string; text: string; failed: boolean };

const BROWSERS = [
	Bun.env.BROWSER,
	'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
	'C:/Program Files/Google/Chrome/Application/chrome.exe',
	'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
	'/usr/bin/google-chrome',
	'/usr/bin/chromium',
];
const LONGEST_MS = 120_000;

const names = Bun.argv.slice(2);
const wanted = new Set(
	names.length ? names : ['sorting', 'betweenLists', 'anything'],
);
let hasFailed = false;
const { promise: finished, resolve: finish } = Promise.withResolvers<void>();

const reports: Plugin = {
	name: 'reports',
	configureServer: ({ middlewares }) => {
		middlewares.use('/report', (request, response) => {
			const chunks: Buffer[] = [];
			request.on('data', chunk => chunks.push(chunk));
			request.on('end', () => {
				response.end();
				take(JSON.parse(Buffer.concat(chunks).toString()));
			});
		});
	},
};

const server = await createServer({
	...config,
	configFile: false,
	root: import.meta.dir,
	logLevel: 'error',
	plugins: [...config.plugins!, reports],
	server: { port: 2231, fs: { allow: ['..'] } },
});
await server.listen();
const [address] = server.resolvedUrls!.local;

const profile = `${Bun.env.TEMP ?? '/tmp'}/drag-trial-${process.pid}`;
const browser = await browserPath();
const pages = [...wanted].map(name =>
	spawn(
		[
			browser,
			'--headless=new',
			'--no-first-run',
			'--window-size=1600,1000',
			`--user-data-dir=${profile}/${name}`,
			`${address}?trial=${name}`,
		],
		{ stdout: 'ignore', stderr: 'ignore' },
	),
);
const isInTime = await Promise.race([
	finished.then(() => true),
	Bun.sleep(LONGEST_MS).then(() => false),
]);
for (const page of pages) page.kill();
await Promise.all(pages.map(page => page.exited));
await server.close();
await $`rm -rf ${profile}`.quiet().nothrow();
if (!isInTime) console.error(`No word from ${[...wanted].join(', ')}.`);
process.exit(hasFailed || !isInTime ? 1 : 0);

function take({ name, text, failed }: Report): void {
	console.log(`${text}\n`);
	hasFailed ||= failed;
	wanted.delete(name);
	if (wanted.size === 0) finish();
}

async function browserPath(): Promise<string> {
	for (const path of BROWSERS)
		if (path && (await file(path).exists())) return path;
	throw new Error('No browser found. Set BROWSER to the path of one.');
}
