import { describe, expect, test } from "bun:test";
import {
	type CardWorld,
	cardFacts,
	reviewCards,
	totalLimit,
} from "./card-facts";
import type { Bank, CreditCard } from "./credit-card";
import type { RecurringExpense } from "./types";

const today = "2026-12-27";
const card = (o: Partial<CreditCard> = {}): CreditCard => ({
	id: "1",
	name: "Card A",
	uses: [],
	...o,
});
const exp = (o: Partial<RecurringExpense> = {}): RecurringExpense => ({
	id: "50",
	name: "Card A fee",
	amount: 590,
	cadence: "yearly",
	active: true,
	startDate: "2023-11-14",
	...o,
});
const world = (o: Partial<CardWorld> = {}): CardWorld => ({
	today,
	banks: [],
	cards: [],
	recurring: [],
	...o,
});
const factsOf = (c: CreditCard, o: Partial<CardWorld> = {}) =>
	cardFacts(c, world({ cards: [c], ...o }));

describe("fee", () => {
	const linked = card({
		annualFee: 999,
		feeExpenseId: "50",
		opened: "2023-08",
	});

	test("comes from the linked expense, whatever the card says", () => {
		expect(factsOf(linked, { recurring: [exp()] }).fee).toEqual({
			amount: 590,
			fromPlan: true,
			renewsOn: "2027-11-14",
			muted: false,
		});
	});

	test("a monthly fee is a year's worth", () => {
		const fee = factsOf(linked, {
			recurring: [exp({ cadence: "monthly", amount: 49.5 })],
		}).fee;
		expect(fee.amount).toBe(594);
	});

	test("an undated linked expense renews when the card was opened", () => {
		const fee = factsOf(linked, {
			recurring: [exp({ startDate: undefined })],
		}).fee;
		expect(fee.renewsOn).toBe("2027-08-01");
	});

	test("a linked expense that ended, is off or is gone leaves the card's own figure", () => {
		for (const recurring of [
			[exp({ endDate: "2026-11-30" })],
			[exp({ active: false })],
			[],
		])
			expect(factsOf(linked, { recurring }).fee).toEqual({
				amount: 999,
				fromPlan: false,
				renewsOn: "2027-08-01",
				muted: false,
			});
	});

	test("a fee that ends before its next charge doesn't renew", () => {
		const f = factsOf(linked, { recurring: [exp({ endDate: "2027-05-01" })] });
		expect(f.fee).toMatchObject({ fromPlan: true, renewsOn: null });
		expect(f.anniversary).toBe("2027-08-01");
	});

	test("a free card has an anniversary but nothing to renew", () => {
		const f = factsOf(card({ annualFee: 0, opened: "2023-08" }));
		expect(f.fee.amount).toBe(0);
		expect(f.fee.renewsOn).toBeNull();
		expect(f.anniversary).toBe("2027-08-01");
	});

	test("no figure is unknown, not free", () => {
		expect(factsOf(card({ opened: "2023-08" })).fee).toMatchObject({
			amount: null,
			renewsOn: null,
		});
	});

	test("reminders switched off on the expense carry over", () => {
		expect(
			factsOf(linked, { recurring: [exp({ remind: false })] }).fee.muted,
		).toBe(true);
	});
});

describe("in use", () => {
	const netflix = exp({ id: "7", name: "Netflix", paidCardId: "1" });

	test("paying something in Plan beats an unused mark", () => {
		const f = factsOf(card({ usage: "unused" }), { recurring: [netflix] });
		expect(f.inUse).toBe(true);
		expect(f.paysFor).toEqual([{ id: "7", name: "Netflix" }]);
	});

	test("its own fee, and payments that ended or are off, don't count", () => {
		const f = factsOf(card({ usage: "unused", feeExpenseId: "50" }), {
			recurring: [
				exp({ paidCardId: "1" }),
				{ ...netflix, endDate: "2026-12-01" },
				{ ...netflix, id: "8", active: false },
				{ ...netflix, id: "9", paidCardId: "2" },
			],
		});
		expect(f.paysFor).toEqual([]);
		expect(f.inUse).toBe(false);
	});

	test("marks: regular and rare are use, none is not", () => {
		expect(factsOf(card({ usage: "regular" })).inUse).toBe(true);
		expect(factsOf(card({ usage: "rare" })).inUse).toBe(true);
		expect(factsOf(card()).inUse).toBe(false);
	});
});

describe("limits", () => {
	const one: Bank = { id: "b1", name: "Bank One", creditLimit: 300000 };
	const two: Bank = { id: "b2", name: "Bank Two", creditLimit: 500000 };
	const a = card({ bankId: "b1" });
	const b = card({ id: "2", name: "Card B", bankId: "b1" });
	const secured = card({
		id: "3",
		name: "Card C",
		bankId: "b1",
		ownLimit: 90000,
	});
	const loose = card({ id: "4", name: "Card D" });
	const closed = card({
		id: "5",
		name: "Card E",
		bankId: "b2",
		closedOn: "2026-05-01",
	});
	const cards = [a, b, secured, loose, closed];

	test("a shared limit counts once, own limits add, unknown ones are counted as unknown", () => {
		expect(totalLimit([one, two], cards)).toEqual({
			total: 390000,
			known: 2,
			of: 3,
		});
	});

	test("a bank without a figure is one more unknown", () => {
		expect(totalLimit([{ id: "b1", name: "Bank One" }], [a, b])).toEqual({
			total: 0,
			known: 0,
			of: 1,
		});
	});

	test("what closing does to them", () => {
		const effect = (c: CreditCard, all = cards) =>
			factsOf(c, { cards: all, banks: [one, two] }).limitEffect;
		expect(effect(a)).toEqual({
			kind: "shared",
			bank: "Bank One",
			amount: 300000,
			withCards: ["Card B"],
		});
		expect(effect(a, [a, { ...b, closedOn: "2026-05-01" }, secured])).toEqual({
			kind: "last",
			bank: "Bank One",
			amount: 300000,
		});
		expect(effect(secured)).toEqual({ kind: "own", amount: 90000 });
		expect(effect(loose)).toEqual({ kind: "unknown" });
	});
});

test("oldest: earliest known opening among open cards, ties included", () => {
	const cards = [
		card({ id: "1", opened: "2022" }),
		card({ id: "2", opened: "2023-11-14" }),
		card({ id: "3", opened: "2019", closedOn: "2025-01-01" }),
		card({ id: "4" }),
		card({ id: "5", opened: "2022" }),
	];
	expect(cards.map((c) => cardFacts(c, world({ cards })).oldest)).toEqual([
		true,
		false,
		false,
		false,
		true,
	]);
});

test("feeStillRunning: closed, and the fee in Plan carries on past it", () => {
	const closed = card({ feeExpenseId: "50", closedOn: "2026-12-01" });
	const running = (c: CreditCard, e: Partial<RecurringExpense>) =>
		factsOf(c, { recurring: [exp(e)] }).feeStillRunning;
	expect(running(closed, {})).toBe(true);
	expect(running(closed, { endDate: "2026-12-01" })).toBe(false);
	expect(running(closed, { active: false })).toBe(false);
	expect(running({ ...closed, closedOn: undefined }, {})).toBe(false);
	// closed today, fee ended with it: already dealt with
	expect(running({ ...closed, closedOn: today }, { endDate: today })).toBe(
		false,
	);
});

describe("reviewCards", () => {
	const review = (cards: CreditCard[], recurring: RecurringExpense[] = []) =>
		reviewCards(world({ cards, recurring }));
	/** a paid card renewing on `date` */
	const paid = (date: string, o: Partial<CreditCard> = {}) =>
		card({ annualFee: 500, opened: `2020-${date.slice(5)}`, ...o });

	test("marked to close is listed, even when it is free", () => {
		expect(review([card({ verdict: "close", annualFee: 0 })])).toEqual([
			{ cardId: "1", reason: "closing", closeBy: null, closeByPassed: false },
		]);
	});

	test("costs money and isn't used", () => {
		expect(review([paid("2027-08-20")])).toEqual([
			{
				cardId: "1",
				reason: "unused",
				closeBy: "2027-08-10",
				closeByPassed: false,
			},
		]);
	});

	test("a card you keep is only listed once its fee is near", () => {
		// 2027-02-25 is 60 days away
		expect(review([paid("2027-02-25", { verdict: "keep" })])).toMatchObject([
			{ reason: "renewing" },
		]);
		expect(review([paid("2027-02-26", { verdict: "keep" })])).toEqual([]);
	});

	test("unused but free, used and far from renewing, or closed: not listed", () => {
		expect(
			review([
				card({ usage: "unused", annualFee: 0 }),
				paid("2027-08-20", { id: "2", usage: "regular" }),
				paid("2027-01-05", { id: "3", closedOn: "2026-12-01" }),
				card({ id: "4", usage: "unused" }),
			]),
		).toEqual([]);
	});

	test("too late to ask before this renewal", () => {
		expect(review([paid("2027-01-01")])).toMatchObject([
			{ closeBy: "2026-12-22", closeByPassed: true },
		]);
	});

	test("soonest first, undated last, then by name", () => {
		const cards = [
			card({ id: "z", name: "Z", verdict: "close" }),
			card({ id: "y", name: "Y", verdict: "close" }),
			paid("2027-08-20", { id: "late" }),
			paid("2027-02-20", { id: "soon" }),
		];
		expect(review(cards).map((r) => r.cardId)).toEqual([
			"soon",
			"late",
			"y",
			"z",
		]);
	});
});
