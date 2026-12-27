/**
 * People other than the app's owner whose name (PAN) a holding can be in. A label for tax planning, not a
 * user of the app (ADR-0019).
 */

export const PERSON_RELATIONS = [
	"parent",
	"grandparent",
	"sibling",
	"adult_child",
	"spouse",
	"minor_child",
	"sons_wife",
	"other",
] as const;
export type PersonRelation = (typeof PERSON_RELATIONS)[number];

export interface Person {
	id: string;
	name: string;
	relation: PersonRelation;
	/** `XXXPK1234L`: the full PAN is stored, but never leaves the server */
	panMasked?: string;
	birthYear?: number;
}

/** A PAN as stored: upper case, no spaces. Null when `raw` isn't shaped like one. */
export function normalizePan(raw: string): string | null {
	const pan = raw.replace(/\s+/g, "").toUpperCase();
	return /^[A-Z]{5}[0-9]{4}[A-Z]$/.test(pan) ? pan : null;
}

/** The tax department's own mask: `ABCPK1234L` → `XXXPK1234L`. */
export function maskPan(pan: string): string {
	return `XXX${pan.slice(3)}`;
}
