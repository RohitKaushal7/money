/**
 * People other than the app's owner whose name (PAN) a holding can be in. A label for tax planning, not a
 * user of the app (ADR-0019).
 */

import type { Investment } from "./types";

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

/** Whether a holding is part of the owner's own plan: net worth, wealth and coverage. */
export function isCounted(inv: Investment): boolean {
	return inv.countsInPlan !== false;
}

/**
 * Whose tax a holding's income falls under: a person's id, or null for the app's owner. Usually whoever's name it
 * is in, except where the law adds the income back to the giver (clubbing): money the owner gave a spouse or son's
 * wife, and anything of a minor child's. `countsInPlan` is what tells the owner's money from their own. An owner id
 * with no person behind it stays that id, so it can never pass for the owner's.
 */
export function taxedAs(inv: Investment, people: Person[]): string | null {
	if (inv.ownerId == null) return null;
	const relation = people.find((p) => p.id === inv.ownerId)?.relation;
	if (relation === "minor_child") return null;
	if ((relation === "spouse" || relation === "sons_wife") && isCounted(inv))
		return null;
	return inv.ownerId;
}
