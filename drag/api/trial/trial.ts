/** What one kind of tries came to; `failures` says for each that failed how to see it again. */
export type Outcome = {
	what: string;
	tries: number;
	failures: string[];
};

export type Trial = () => Promise<Outcome[]>;
