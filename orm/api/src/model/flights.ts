/** What a write under way sends, by column. */
export interface Flight {
	values: Readonly<Record<string, unknown>>;
	/** Every column it was to send at some moment; a `:before` handler or a later edit may have taken one out. */
	readonly columns: Set<string>;
}

/** The writes of one model under way, the last begun last. */
export class Flights {
	private readonly underWay: Flight[] = [];

	/** Notes a write as under way until `end` is given what this returns. */
	begin(): Flight {
		const flight: Flight = { values: {}, columns: new Set() };
		this.underWay.push(flight);
		return flight;
	}

	end(flight: Flight): void {
		const index = this.underWay.indexOf(flight);
		if (index !== -1) this.underWay.splice(index, 1);
	}

	get areUnderWay(): boolean {
		return this.underWay.length > 0;
	}

	/** Whether `picks` picks what a write under way sends. */
	some(
		picks: (values: Readonly<Record<string, unknown>>) => boolean,
	): boolean {
		return this.underWay.some(({ values }) => picks(values));
	}

	/** The write begun last that sends `column`, `own` aside. */
	last(column: string, own?: Flight): Flight | undefined {
		return this.underWay
			.filter(flight => flight !== own && column in flight.values)
			.at(-1);
	}
}
