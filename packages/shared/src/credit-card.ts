/**
 * A credit card as its owner describes it (ADR-0020): why they have it, what they use it for, what it earns
 * nothing on. The app remembers the owner's picks; it never works out a "best" card.
 */

import { isISODate } from "./dates";

export const CARD_VERDICTS = ["keep", "unsure", "close"] as const;
export type CardVerdict = (typeof CARD_VERDICTS)[number];
export const CARD_USAGES = ["regular", "rare", "unused"] as const;
export type CardUsage = (typeof CARD_USAGES)[number];

/** On a good line, marks the card to fall back on when nothing else is noted for what is being paid. */
export const EVERYTHING_ELSE = "everything else";

/** One line of what a card is good for, or earns nothing on, in the owner's own words. */
export interface CardUse {
	/** any of these finds the line: "swiggy", "instamart" */
	words: string[];
	/** bad = it earns nothing there, or the owner avoids it */
	kind: "good" | "bad";
	/** "10% off" */
	gets?: string;
	/** "once a month" */
	condition?: string;
	/** the owner's own pick for these words; good lines only */
	starred?: boolean;
}

export interface Bank {
	id: string;
	name: string;
	/** INR, shared by its cards; absent = not known */
	creditLimit?: number;
}

export interface CreditCard {
	id: string;
	name: string;
	bankId?: string;
	last4?: string;
	why?: string;
	verdict?: CardVerdict;
	usage?: CardUsage;
	uses: CardUse[];
	notes?: string;
	/** INR, when it doesn't share its bank's limit */
	ownLimit?: number;
	/** day of the month the bill is made */
	billDay?: number;
	/** day of the month the bill is due */
	dueDay?: number;
	/** YYYY, YYYY-MM or YYYY-MM-DD: as much as the owner knows */
	opened?: string;
	/** INR a year with GST; 0 = free for life, absent = not known */
	annualFee?: number;
	feeWaiver?: string;
	/** the recurring expense in Plan that is this card's fee */
	feeExpenseId?: string;
	/** YYYY-MM-DD; absent = open */
	closedOn?: string;
}

/** Lower case, with everything but letters and digits as single spaces, so "Big-Basket!" is "big basket". */
export function normalizePhrase(s: string): string {
	return s
		.toLowerCase()
		.replace(/[^\p{L}\p{M}\p{N}]+/gu, " ")
		.trim();
}

/** A line's words as stored: trimmed, lower case, none repeated and none without a letter or digit. */
export function cleanWords(raw: string[]): string[] {
	const byPhrase = new Map<string, string>();
	for (const r of raw) {
		const phrase = normalizePhrase(r);
		if (phrase && !byPhrase.has(phrase))
			byPhrase.set(phrase, r.trim().toLowerCase());
	}
	return [...byPhrase.values()];
}

/** Whether `s` is a year, a year and month, or a full date that exists. */
export function isPartialDate(s: string): boolean {
	if (/^\d{4}$/.test(s)) return true;
	if (/^\d{4}-\d{2}$/.test(s)) return isISODate(`${s}-01`);
	return isISODate(s);
}
