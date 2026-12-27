/**
 * "What are you paying for?": which cards the owner has noted something about, and what. Four answers are kept
 * apart on purpose: their pick, also good, earns nothing, and not noted. The last two look alike and mean
 * opposite things at the till.
 */

import {
	type CardUse,
	type CreditCard,
	EVERYTHING_ELSE,
	normalizePhrase,
} from "./credit-card";

export interface CardHit {
	cardId: string;
	/** its good lines that match, starred first (for a fallback: its "everything else" lines) */
	good: CardUse[];
	/**
	 * Its bad lines that match, by the phrase that did. `full` = the query covers the whole phrase; otherwise the
	 * line is about something narrower ("amazon pay" for "amazon") and is only a caution.
	 */
	bad: { phrase: string; full: boolean; use: CardUse }[];
}

export interface CardFindings {
	pick: CardHit[];
	good: CardHit[];
	/** for "everything else"; only when `pick` and `good` are empty */
	fallback: CardHit[];
	nothing: CardHit[];
	notNoted: CardHit[];
}

/**
 * Null when `phrase` doesn't match the query's words; otherwise whether the query covers all of it. "Everything
 * else" is a marker, not something one pays for, so "ev" or "electricity" never finds it.
 */
function match(phrase: string, query: string[]): { full: boolean } | null {
	if (phrase === EVERYTHING_ELSE) return null;
	const words = normalizePhrase(phrase).split(" ");
	const touched = (w: string) => query.some((q) => w.startsWith(q));
	const narrower = query.every((q) => words.some((w) => w.startsWith(q)));
	const broader = words.every((w) => query.includes(w));
	return narrower || broader ? { full: words.every(touched) } : null;
}

const starredFirst = (a: CardUse, b: CardUse) =>
	Number(b.starred ?? false) - Number(a.starred ?? false);

/** Every open card, sorted into what the owner has said about it for `query`. Groups are in name order. */
export function findCards(query: string, cards: CreditCard[]): CardFindings {
	const out: CardFindings = {
		pick: [],
		good: [],
		fallback: [],
		nothing: [],
		notNoted: [],
	};
	const words = normalizePhrase(query).split(" ").filter(Boolean);
	if (words.length === 0) return out;

	const open = cards
		.filter((c) => !c.closedOn)
		.sort((a, b) => a.name.localeCompare(b.name));
	const rest: { card: CreditCard; hit: CardHit }[] = [];
	for (const card of open) {
		const hit: CardHit = {
			cardId: card.id,
			good: card.uses
				.filter(
					(u) => u.kind === "good" && u.words.some((w) => match(w, words)),
				)
				.sort(starredFirst),
			bad: card.uses
				.filter((u) => u.kind === "bad")
				.flatMap((use) =>
					use.words.flatMap((phrase) => {
						const m = match(phrase, words);
						return m ? [{ phrase, full: m.full, use }] : [];
					}),
				),
		};
		if (hit.good.some((u) => u.starred)) out.pick.push(hit);
		else if (hit.good.length > 0) out.good.push(hit);
		else if (hit.bad.some((b) => b.full)) out.nothing.push(hit);
		else rest.push({ card, hit });
	}

	const answered = out.pick.length + out.good.length > 0;
	for (const { card, hit } of rest) {
		const anything = card.uses
			.filter((u) => u.kind === "good" && u.words.includes(EVERYTHING_ELSE))
			.sort(starredFirst);
		if (!answered && anything.length > 0)
			out.fallback.push({ ...hit, good: anything });
		else out.notNoted.push(hit);
	}
	return out;
}

/** What to offer under the search box: every word on open cards' good lines, starred ones first, then A–Z. */
export function searchWords(cards: CreditCard[]): string[] {
	const starred = new Map<string, boolean>();
	for (const card of cards) {
		if (card.closedOn) continue;
		for (const u of card.uses) {
			if (u.kind !== "good") continue;
			for (const w of u.words)
				if (w !== EVERYTHING_ELSE)
					starred.set(w, (starred.get(w) ?? false) || (u.starred ?? false));
		}
	}
	return [...starred.entries()]
		.sort(([a, sa], [b, sb]) => Number(sb) - Number(sa) || a.localeCompare(b))
		.map(([w]) => w);
}
