import { describe, expect, test } from "bun:test";
import { type CardHit, findCards, searchWords } from "./card-search";
import type { CardUse, CreditCard } from "./credit-card";

const good = (...words: string[]): CardUse => ({ words, kind: "good" });
const starred = (...words: string[]): CardUse => ({
	words,
	kind: "good",
	starred: true,
});
const bad = (...words: string[]): CardUse => ({ words, kind: "bad" });
const card = (id: string, ...uses: CardUse[]): CreditCard => ({
	id,
	name: `Card ${id}`,
	uses,
});

const all = [
	card("A", starred("insurance")),
	card("B", { ...good("insurance", "swiggy"), gets: "1%" }),
	card("C", bad("insurance")),
	card("D"),
	card("E", good("everything else")),
	{ ...card("F", starred("insurance", "gold")), closedOn: "2026-01-01" },
	card("P", bad("amazon pay")),
];
const ids = (hits: CardHit[]) => hits.map((h) => h.cardId);

describe("findCards", () => {
	test("insurance: pick, also good, nothing and not noted stay apart", () => {
		const r = findCards("insurance", all);
		expect(ids(r.pick)).toEqual(["A"]);
		expect(ids(r.good)).toEqual(["B"]);
		expect(r.good[0]?.good[0]?.gets).toBe("1%");
		expect(ids(r.nothing)).toEqual(["C"]);
		expect(ids(r.notNoted)).toEqual(["D", "E", "P"]);
		expect(r.fallback).toEqual([]);
	});

	test("partial and longer queries match", () => {
		expect(ids(findCards("insur", all).pick)).toEqual(["A"]);
		expect(ids(findCards("Car Insurance!", all).pick)).toEqual(["A"]);
	});

	test("a different kind of the same thing doesn't match", () => {
		const r = findCards("life insurance", [card("X", good("car insurance"))]);
		expect(ids(r.notNoted)).toEqual(["X"]);
	});

	test("everything else answers only when nothing good matches", () => {
		const r = findCards("jewellery", all);
		expect(ids(r.fallback)).toEqual(["E"]);
		expect(r.fallback[0]?.good[0]?.words).toEqual(["everything else"]);
		expect(ids(r.notNoted)).not.toContain("E");
	});

	test("everything else never answers for a card that earns nothing on it", () => {
		const both = card("G", good("everything else"), bad("jewellery"));
		const r = findCards("jewellery", [both]);
		expect(r.fallback).toEqual([]);
		expect(ids(r.nothing)).toEqual(["G"]);
	});

	test('a search that only looks like "everything else" is not a pick', () => {
		const any = card("E", starred("everything else"));
		for (const q of ["ev", "electricity", "el", "everything else"]) {
			const r = findCards(q, [any]);
			expect(ids(r.pick)).toEqual([]);
			expect(ids(r.fallback)).toEqual(["E"]);
		}
	});

	test("a narrower bad line is a caution, not a verdict", () => {
		const r = findCards("amazon", all);
		expect(r.nothing).toEqual([]);
		expect(r.notNoted.find((h) => h.cardId === "P")?.bad).toMatchObject([
			{ phrase: "amazon pay", full: false },
		]);
		expect(ids(findCards("amazon pay", all).nothing)).toEqual(["P"]);
	});

	test("a narrower bad line keeps a card as the fallback, with its caution", () => {
		const both = card("G", good("everything else"), bad("amazon pay"));
		const r = findCards("amazon", [both]);
		expect(ids(r.fallback)).toEqual(["G"]);
		expect(r.fallback[0]?.bad).toHaveLength(1);
	});

	test("good and bad together: stays good and carries the bad line", () => {
		const r = findCards("fuel", [card("H", good("fuel"), bad("fuel"))]);
		expect(ids(r.good)).toEqual(["H"]);
		expect(r.good[0]?.bad[0]?.full).toBe(true);
	});

	test("a card's starred line comes first, groups are in name order", () => {
		const two = card("Z", good("fuel"), starred("fuel", "petrol"));
		const r = findCards("fuel", [two, card("Y", starred("fuel"))]);
		expect(ids(r.pick)).toEqual(["Y", "Z"]);
		expect(r.pick[1]?.good.map((u) => u.starred ?? false)).toEqual([
			true,
			false,
		]);
	});

	test("an empty or punctuation-only query finds nothing at all", () => {
		for (const q of ["", "  ", "!!"])
			expect(findCards(q, all)).toEqual({
				pick: [],
				good: [],
				fallback: [],
				nothing: [],
				notNoted: [],
			});
	});
});

test("searchWords: open cards' good words, starred first, each once", () => {
	const more = [...all, card("Q", good("fuel", "insurance"))];
	expect(searchWords(more)).toEqual(["insurance", "fuel", "swiggy"]);
});
