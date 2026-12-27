import { describe, expect, test } from "bun:test";
import { type CardName, readPaidWith, storePaidWith } from "./paid-with";

const cards: CardName[] = [
	{ id: 1, name: "Card A", open: true },
	{ id: 2, name: "Old Card", open: false },
];

describe("storePaidWith", () => {
	test("an open card's name, in any case and spacing, becomes a link", () => {
		expect(storePaidWith(" card a ", cards, null)).toEqual({
			paidWith: null,
			paidCardId: 1,
		});
	});
	test("anything else stays text", () => {
		expect(storePaidWith("UPI", cards, 1)).toEqual({
			paidWith: "UPI",
			paidCardId: null,
		});
	});
	test("nothing clears both", () => {
		expect(storePaidWith(null, cards, 1)).toEqual({
			paidWith: null,
			paidCardId: null,
		});
	});
	test("a closed card keeps a link it already has, but gets no new one", () => {
		expect(storePaidWith("Old Card", cards, 2).paidCardId).toBe(2);
		expect(storePaidWith("Old Card", cards, null)).toEqual({
			paidWith: "Old Card",
			paidCardId: null,
		});
	});
});

describe("readPaidWith", () => {
	const read = (paidWith: string | null, paidCardId: number | null) =>
		readPaidWith({ paidWith, paidCardId }, cards);
	test("a link reads as the card's name now", () => {
		expect(read(null, 1)).toEqual({ paidWith: "Card A", paidCardId: "1" });
		expect(read(null, 2)).toEqual({ paidWith: "Old Card", paidCardId: "2" });
	});
	test("a link to a card that is gone reads as not set", () => {
		expect(read(null, 9)).toEqual({});
	});
	test("text that names an open card reads as linked", () => {
		expect(read("card a", null)).toEqual({
			paidWith: "Card A",
			paidCardId: "1",
		});
	});
	test("other text, and a closed card's name, stay text", () => {
		expect(read("UPI", null)).toEqual({ paidWith: "UPI" });
		expect(read("Old Card", null)).toEqual({ paidWith: "Old Card" });
		expect(read(null, null)).toEqual({});
	});
});
