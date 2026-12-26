import { betweenLists, sorting } from './jumps';
import { anything } from './leftovers';
import type { Outcome, Trial } from './trial';

const TRIALS: Record<string, Trial> = { sorting, betweenLists, anything };
const SHOWN_FAILURES = 5;

/** Runs the trial the address names, shows what it came to, and hands it to `run.ts`. */
async function run(name: string): Promise<void> {
	const errors: string[] = [];
	const note = (event: Event) => {
		const { reason, message } = event as PromiseRejectionEvent & ErrorEvent;
		errors.push(String(reason?.stack ?? reason ?? message));
	};
	window.addEventListener('error', note);
	window.addEventListener('unhandledrejection', note);
	const outcomes = await TRIALS[name]!();
	const what = `errors in ${name}`;
	outcomes.push({ what, tries: 1, failures: [...new Set(errors)] });
	const report = document.createElement('pre');
	report.textContent = outcomes.flatMap(linesOf).join('\n');
	document.body.append(report);
	const failed = outcomes.some(({ failures }) => failures.length > 0);
	await fetch('/report', {
		method: 'POST',
		body: JSON.stringify({ name, text: report.textContent, failed }),
	});
}

function linesOf({ what, tries, failures }: Outcome): string[] {
	return [
		`${what.padEnd(52)} ${failures.length} of ${tries} failed`,
		...failures.slice(0, SHOWN_FAILURES).map(failure => `    ${failure}`),
	];
}

const name = new URLSearchParams(location.search).get('trial') ?? 'sorting';
void run(name);
