export interface Event {
	start: Date;
	end: Date;
	/** A reversed annual range may end next year if the March view confirms it. */
	possibleEnd?: Date;
	title: string;
	fullTitle?: string;
	url?: string;
}

export interface Env {
	KNUE_CAL_KV: KVNamespace;
}
