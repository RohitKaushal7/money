import { describe, expect, test } from "bun:test";
import type { CardFacts, CardReview, CreditCard } from "@money/shared";
import {
	type CardApi,
	type CardForm,
	comingUp,
	formOf,
	groupByBank,
	isDirty,
	limitEffectText,
	openedText,
	parseOpened,
	patchOf,
	problemIn,
	reviewText,
	saveCard,
	suggestWords,
	takeWord,
} from "./cards";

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

describe("comingUp", () => {
	const dates = { cycleStart: "2026-12-13", nextBill: "2027-01-12" };
	const fee = {
		amount: 590,
		fromPlan: true,
		renewsOn: "2027-11-14",
		muted: false,
	};
	test("the cycle, and when a paid card renews", () => {
		expect(comingUp(card({ dates, fee, anniversary: "2027-11-20" }))).toEqual([
			"This cycle: 13 Dec to 12 Jan",
			"Fee renews 14 Nov",
		]);
	});
	test("a free card's anniversary", () => {
		expect(comingUp(card({ anniversary: "2027-11-20" }))).toEqual([
			"Anniversary 20 Nov",
		]);
	});
	test("nothing known, or closed: nothing", () => {
		expect(comingUp(card())).toEqual([]);
		expect(comingUp(card({ dates, fee, closedOn: "2026-12-01" }))).toEqual([]);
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

const form = (o: Partial<CardForm> = {}): CardForm => ({ ...formOf(), ...o });
const row = (o: Partial<CardForm["uses"][number]> = {}) => ({
	key: "k",
	words: "fuel",
	kind: "good" as const,
	gets: "",
	condition: "",
	starred: false,
	...o,
});

describe("patchOf", () => {
	const saved = card({
		bankId: "1",
		last4: "1234",
		notes: "x".repeat(20_001),
		uses: [
			{ words: ["swiggy", "instamart"], kind: "good", gets: "10%" },
			{ words: ["rent"], kind: "bad" },
		],
		billDay: 12,
		opened: "2023-11",
		annualFee: 0,
	});
	const base = formOf(saved, [{ id: "1", name: "Bank One" }]);

	test("an untouched card sends nothing, however long its notes", () => {
		expect(patchOf(base, base)).toEqual({});
	});

	test("only what changed is sent, and an emptied field clears it", () => {
		expect(patchOf(base, { ...base, billDay: "", why: "Free" })).toEqual({
			billDay: null,
			why: "Free",
		});
		expect(patchOf(base, { ...base, bank: "" })).toEqual({ bank: null });
	});

	test("lines: words split on commas, blank ones dropped, others kept as they are", () => {
		const uses = [
			row({ words: "Swiggy, instamart ,swiggy", gets: "10%", starred: true }),
			row({ words: " , " }),
			row({ words: "rent", kind: "bad", starred: true }),
		];
		expect(patchOf(base, { ...base, uses }).uses).toEqual([
			{
				words: ["swiggy", "instamart"],
				kind: "good",
				gets: "10%",
				starred: true,
			},
			{ words: ["rent"], kind: "bad" },
		]);
	});

	test("the fee is one of: not noted, free, an amount, or an expense in Plan", () => {
		const paid = form({ name: "Card A", feeKind: "amount", feeAmount: "590" });
		expect(patchOf(formOf(), paid)).toEqual({ name: "Card A", annualFee: 590 });
		const inPlan = formOf(card({ feeExpenseId: "7", annualFee: 590 }));
		expect(inPlan.feeKind).toBe("plan");
		expect(patchOf(inPlan, { ...inPlan, feeKind: "free" })).toEqual({
			annualFee: 0,
			feeExpenseId: null,
		});
		expect(patchOf(inPlan, { ...inPlan, feeKind: "" })).toEqual({
			annualFee: null,
			feeExpenseId: null,
		});
		expect(
			patchOf(formOf(), form({ feeKind: "plan", feeExpenseId: "7" })),
		).toEqual({ feeExpenseId: 7 });
	});

	test("its own limit goes when it shares the bank's again", () => {
		const own = formOf(card({ ownLimit: 90000 }));
		expect(own.limitKind).toBe("own");
		expect(patchOf(own, { ...own, limitKind: "shared" })).toEqual({
			ownLimit: null,
		});
	});
});

test("problemIn: the first thing in the way of saving", () => {
	const problem = (o: Partial<CardForm>) =>
		problemIn(form({ name: "Card A", ...o }), today);
	expect(problem({})).toBeUndefined();
	expect(problem({ name: " " })).toBe("Give it a name");
	expect(problem({ last4: "12" })).toBe("Last 4 digits, or leave it empty");
	expect(problem({ billDay: "32" })).toBe("Bill day is 1 to 31");
	expect(problem({ dueDay: "0" })).toBe("Due day is 1 to 31");
	expect(problem({ opened: "2999" })).toBe("That date hasn't come yet");
	expect(problem({ opened: "soon" })).toBe(
		"When it was opened: a year, a month like 11-2023, or a date",
	);
	expect(problem({ feeKind: "amount" })).toBe("Add the yearly fee");
	expect(problem({ feeKind: "plan" })).toBe("Pick its fee from Plan");
	expect(problem({ limitKind: "own" })).toBe("Add its own limit");
	expect(problem({ uses: [row({ words: "x".repeat(41) })] })).toBe(
		"Keep each word or phrase under 40 letters",
	);
	expect(problem({ uses: [row({ words: "", gets: "10%" })] })).toBe(
		"One of the lines says what you get but not on what",
	);
	expect(problem({ closedOn: null })).toBe("That closing date isn't right");
});

test("opened: typed the way dates are here, kept as much as is known", () => {
	expect(
		["2023", "11-2023", "11/2023", "Nov 2023", "14-11-2023"].map(parseOpened),
	).toEqual(["2023", "2023-11", "2023-11", "2023-11", "2023-11-14"]);
	expect(
		["", "2023-11", "13-2023", "soon", "31-02-2023"].map(parseOpened),
	).toEqual(["", "2023-11", null, null, null]);
	for (const iso of ["2023", "2023-11", "2023-11-14"])
		expect(parseOpened(openedText(iso))).toBe(iso);
});

test("words: suggests for the one being typed, and completes it", () => {
	const known = ["fuel", "food", "insurance"];
	expect(suggestWords("swiggy, fo", known)).toEqual(["food"]);
	expect(suggestWords("fuel, f", known)).toEqual(["food"]);
	expect(suggestWords("fuel, ", known)).toEqual(["food", "insurance"]);
	expect(takeWord("swiggy, fo", "food")).toBe("swiggy, food, ");
	expect(takeWord("", "food")).toBe("food, ");
});

describe("saveCard", () => {
	/** Records what is called; the ones named in `fail` throw. */
	const fake = (...fail: (keyof CardApi)[]) => {
		const calls: [string, unknown][] = [];
		const step =
			<T>(name: keyof CardApi, result: T) =>
			async (input: unknown): Promise<T> => {
				calls.push([name, input]);
				if (fail.includes(name)) throw new Error("offline");
				return result;
			};
		const view = card({ id: "9", bankId: "3" });
		const api: CardApi = {
			addCard: step("addCard", view),
			updateCard: step("updateCard", view),
			updateBank: step("updateBank", null),
			addExpense: step("addExpense", { id: "70" }),
			updateExpense: step("updateExpense", null),
		};
		return { api, calls };
	};
	const paid = form({
		name: "Card A",
		feeKind: "amount",
		feeAmount: "590",
		addFeeToPlan: true,
	});

	test("a new card, its fee added to Plan and linked", async () => {
		const { api, calls } = fake();
		expect(await saveCard(api, null, formOf(), paid)).toEqual({ id: "9" });
		expect(calls).toEqual([
			["addCard", { name: "Card A", annualFee: 590 }],
			[
				"addExpense",
				{
					name: "Card A fee",
					amount: 590,
					cadence: "yearly",
					category: "fees_charges",
					paidWith: "Card A",
				},
			],
			["updateCard", { id: 9, feeExpenseId: 70 }],
		]);
	});

	test("the fee failing leaves the card saved, and trying again never adds it twice", async () => {
		const first = fake("addExpense");
		const r = await saveCard(first.api, null, formOf(), paid);
		expect(r.id).toBe("9");
		expect(r.problem).toBe(
			"Card saved, but its fee wasn't added to Plan. Try again.",
		);
		const again = fake();
		await saveCard(again.api, r.id, r.base as CardForm, r.now as CardForm);
		expect(again.calls.map(([name]) => name)).toEqual([
			"addExpense",
			"updateCard",
		]);
	});

	test("the link failing doesn't add the expense twice", async () => {
		let n = 0;
		const { api } = fake();
		const updateCard = api.updateCard;
		api.updateCard = (input) => {
			if (n++ === 0) throw new Error("offline");
			return updateCard(input);
		};
		const r = await saveCard(api, null, formOf(), paid);
		const again = fake();
		expect(
			await saveCard(again.api, r.id, r.base as CardForm, r.now as CardForm),
		).toEqual({ id: "9" });
		expect(again.calls).toEqual([["updateCard", { id: 9, feeExpenseId: 70 }]]);
	});

	test("the card itself failing is an error, with nothing else tried", async () => {
		const { api, calls } = fake("addCard");
		await expect(saveCard(api, null, formOf(), paid)).rejects.toThrow(
			"offline",
		);
		expect(calls).toHaveLength(1);
	});

	test("a card deleted elsewhere meanwhile is an error, not a silent success", async () => {
		const { api } = fake();
		api.updateCard = async () => null;
		const base = formOf(card({ id: "9" }));
		await expect(
			saveCard(api, "9", base, { ...base, why: "x" }),
		).rejects.toThrow("gone");
	});

	test("a limit typed for a bank without one goes to the bank", async () => {
		const { api, calls } = fake();
		const now = form({ name: "Card A", bank: "Bank One", bankLimit: "300000" });
		await saveCard(api, null, formOf(), now);
		expect(calls[1]).toEqual(["updateBank", { id: 3, creditLimit: 300000 }]);
	});

	test("a limit typed before the bank was corrected never replaces a noted one", async () => {
		const banks = [{ id: "3", name: "Bank One", creditLimit: 300000 }];
		const now = form({ name: "Card A", bank: "bank one", bankLimit: "500000" });
		const { api, calls } = fake();
		expect(await saveCard(api, null, formOf(), now, banks)).toEqual({
			id: "9",
		});
		expect(calls.map(([name]) => name)).toEqual(["addCard"]);
		const stored = form({ name: "Card A", bank: "Bank One" });
		expect(isDirty(stored, { ...stored, bankLimit: "500000" }, banks)).toBe(
			false,
		);
		expect(isDirty(stored, { ...stored, bankLimit: "500000" }, [])).toBe(true);
	});

	test("closing ends the fee in Plan on the same day, only when asked", async () => {
		const open = formOf(
			card({
				id: "9",
				feeExpenseId: "7",
				fee: { amount: 590, fromPlan: true, renewsOn: null, muted: false },
			}),
		);
		const closing = { ...open, closedOn: today };
		const asked = fake();
		await saveCard(asked.api, "9", open, closing);
		expect(asked.calls).toEqual([
			["updateCard", { id: 9, closedOn: today }],
			["updateExpense", { id: 7, endDate: today }],
		]);
		const not = fake();
		await saveCard(not.api, "9", open, { ...closing, endFee: false });
		expect(not.calls).toHaveLength(1);
	});

	test("an edit that has nothing to do with closing never ends a fee", async () => {
		const closed = formOf(
			card({ id: "9", feeExpenseId: "7", closedOn: today }),
		);
		const { api, calls } = fake();
		await saveCard(api, "9", closed, { ...closed, why: "x" });
		expect(calls.map(([name]) => name)).toEqual(["updateCard"]);
	});
});
