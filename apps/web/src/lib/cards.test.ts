import { describe, expect, test } from "bun:test";
import type { CardFacts, CardReview, CreditCard } from "@money/shared";
import { groupByBank, limitEffectText, reviewText } from "./cards";

const fmt = (n: number) => `₹${n.toLocaleString("en-IN")}`;
const today = "2026-12-27";

type View = CreditCard & CardFacts;
const card = (o: Partial<View> = {}): View => ({
	id: "1",
	name: "Card A",
	uses: [],
	dates: {},
	fee: { amount: null, fromPlan: false, renewsOn: null, muted: false },
	anniversary: null,
	paysFor: [],
	inUse: false,
	limitEffect: { kind: "unknown" },
	oldest: false,
	feeStillRunning: false,
	...o,
});

describe("limitEffectText", () => {
	test("says what stays and what goes", () => {
		const shared = {
			kind: "shared",
			bank: "Bank One",
			withCards: ["Card B"],
		} as const;
		expect(limitEffectText({ ...shared, amount: 300000 }, fmt)).toBe(
			"Bank One's ₹3,00,000 limit stays, shared with Card B",
		);
		expect(
			limitEffectText({ ...shared, withCards: ["Card B", "C", "D"] }, fmt),
		).toBe("Bank One's limit stays, shared with Card B, C and D");
		expect(
			limitEffectText({ kind: "last", bank: "Bank One", amount: 300000 }, fmt),
		).toBe("Your last card at Bank One, so its ₹3,00,000 limit goes");
		expect(limitEffectText({ kind: "last", bank: "Bank One" }, fmt)).toBe(
			"Your last card at Bank One, so its limit goes",
		);
		expect(limitEffectText({ kind: "own", amount: 90000 }, fmt)).toBe(
			"Its own ₹90,000 limit goes",
		);
		expect(limitEffectText({ kind: "unknown" }, fmt)).toBe("Limit not noted");
	});
});

describe("reviewText", () => {
	const fee = {
		amount: 590,
		fromPlan: true,
		renewsOn: "2027-11-14",
		muted: false,
	};
	const review = (o: Partial<CardReview> = {}): CardReview => ({
		cardId: "1",
		reason: "unused",
		closeBy: "2027-11-04",
		closeByPassed: false,
		...o,
	});

	test("unused is only said when the owner said it", () => {
		expect(
			reviewText(card({ fee, usage: "unused" }), review(), today, fmt).headline,
		).toBe("₹590 a year, unused");
		expect(reviewText(card({ fee }), review(), today, fmt).headline).toBe(
			"₹590 a year, no use marked",
		);
	});

	test("everything that matters before closing, in order", () => {
		const c = card({
			fee,
			verdict: "close",
			feeWaiver: "spend 2L",
			limitEffect: { kind: "own", amount: 90000 },
			paysFor: [
				{ id: "1", name: "Phone" },
				{ id: "2", name: "Broadband" },
			],
			oldest: true,
		});
		expect(reviewText(c, review({ reason: "closing" }), today, fmt)).toEqual({
			headline: "Marked to close · ₹590 a year",
			details: [
				"Fee waiver: spend 2L",
				"Renews 14 Nov",
				"Ask to close by 4 Nov",
				"Its own ₹90,000 limit goes",
				"Move first: Phone, Broadband",
				"Your oldest card",
			],
		});
	});

	test("too late to ask says how soon it renews instead", () => {
		const c = card({ fee: { ...fee, renewsOn: "2027-01-01" } });
		const r = review({ closeBy: "2026-12-22", closeByPassed: true });
		expect(reviewText(c, r, today, fmt).details).toEqual([
			"Renews in 5 days",
			"Limit not noted",
		]);
	});

	test("a card being kept isn't told how to close", () => {
		const c = card({ fee, verdict: "keep", oldest: true });
		expect(reviewText(c, review({ reason: "renewing" }), today, fmt)).toEqual({
			headline: "₹590 a year",
			details: ["Renews 14 Nov"],
		});
	});

	test("a free card marked to close has no renewal", () => {
		const c = card({
			verdict: "close",
			fee: { ...fee, amount: 0, renewsOn: null },
		});
		const r = review({ reason: "closing", closeBy: null });
		expect(reviewText(c, r, today, fmt)).toEqual({
			headline: "Marked to close",
			details: ["Limit not noted"],
		});
	});
});

test("groupByBank: banks by name, cards without one last, closed cards left out", () => {
	const banks = [
		{ id: "2", name: "Bank Two" },
		{ id: "1", name: "Bank One" },
		{ id: "3", name: "Bank Three" },
	];
	const cards = [
		card({ id: "a", name: "Z", bankId: "2" }),
		card({ id: "b", name: "Loose" }),
		card({ id: "c", name: "B", bankId: "1" }),
		card({ id: "d", name: "A", bankId: "1" }),
		card({ id: "e", bankId: "3", closedOn: "2026-01-01" }),
		card({ id: "f", name: "Lost", bankId: "99" }),
	];
	expect(
		groupByBank({ banks, cards }).map((g) => [
			g.bank?.name ?? null,
			g.cards.map((c) => c.id),
		]),
	).toEqual([
		["Bank One", ["d", "c"]],
		["Bank Two", ["a"]],
		[null, ["b", "f"]],
	]);
});
