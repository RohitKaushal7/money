import { describe, expect, test } from "bun:test";
import {
	computeReminders,
	formatAmount,
	hasScheduledReminder,
	istToday,
	KIND_SPECS,
	nextRunAt,
	type ReminderCard,
	resolvePrefs,
} from "./notifications";
import type { Investment, RecurringExpense } from "./types";

const exp = (o: Partial<RecurringExpense> = {}): RecurringExpense => ({
	id: "1",
	name: "Netflix",
	amount: 649,
	cadence: "monthly",
	active: true,
	startDate: "2026-01-05",
	...o,
});

const inv = (
	o: Partial<Investment & { lastValuedOn?: string }> = {},
): Investment & { lastValuedOn?: string } => ({
	id: "h1",
	name: "Bond A",
	type: "bond",
	incomeClass: "income",
	valuationSource: "manual",
	isPassiveIncomeSource: true,
	active: true,
	...o,
});

const run = (
	today: string,
	o: {
		recurring?: RecurringExpense[];
		investments?: (Investment & { lastValuedOn?: string })[];
		newestTxnDate?: string | null;
		cards?: ReminderCard[];
	},
	prefs = {},
) =>
	computeReminders(
		{
			today,
			recurring: o.recurring ?? [],
			investments: o.investments ?? [],
			newestTxnDate: o.newestTxnDate ?? null,
			cards: o.cards ?? [],
		},
		prefs,
	);

describe("time", () => {
	test("istToday at 20:00 UTC is the next IST day", () => {
		expect(istToday(new Date("2026-12-04T20:00:00Z"))).toBe("2026-12-05");
	});
	test("nextRunAt is the next 09:00 IST strictly after now", () => {
		expect(nextRunAt(new Date("2026-12-04T03:00:00Z")).toISOString()).toBe(
			"2026-12-04T03:30:00.000Z",
		);
		expect(nextRunAt(new Date("2026-12-04T03:30:00Z")).toISOString()).toBe(
			"2026-12-05T03:30:00.000Z",
		);
	});
});

describe("prefs", () => {
	test("defaults and clamping", () => {
		expect(resolvePrefs({}).subscription_due).toEqual({
			enabled: true,
			days: 1,
		});
		expect(
			resolvePrefs({ statement_import_due: { days: 999 } }).statement_import_due
				.days,
		).toBe(365);
		expect(
			resolvePrefs({ statement_import_due: { days: -4 } }).statement_import_due
				.days,
		).toBe(0);
		expect(
			resolvePrefs({ subscription_due: { days: null } }).subscription_due.days,
		).toBe(1);
	});
});

describe("subscription_due", () => {
	test("fires within window", () => {
		const r = run("2026-12-04", { recurring: [exp()] });
		expect(r).toHaveLength(1);
		expect(r[0]?.key).toBe("subscription_due:exp:1:2026-12-05");
		expect(r[0]?.title).toBe("Netflix charges tomorrow");
		expect(r[0]?.url).toBe("/plan?expense=1");
		expect(run("2026-12-03", { recurring: [exp()] })).toHaveLength(0);
	});
	test("today and n days copy, paidWith detail", () => {
		const r = run("2026-12-05", { recurring: [exp({ paidWith: "HDFC" })] });
		expect(r[0]?.title).toBe("Netflix charges today");
		expect(r[0]?.detail).toBe("HDFC");
		const r3 = run(
			"2026-12-02",
			{ recurring: [exp()] },
			{ subscription_due: { days: 3 } },
		);
		expect(r3[0]?.title).toBe("Netflix charges in 3 days");
	});
	test("skips remind=false, amount 0, no startDate, inactive", () => {
		for (const o of [
			{ remind: false },
			{ amount: 0 },
			{ startDate: undefined },
			{ active: false },
		]) {
			expect(run("2026-12-04", { recurring: [exp(o)] })).toHaveLength(0);
		}
	});
	test("amount label uses the expense currency", () => {
		const r = run("2026-12-04", {
			recurring: [exp({ amount: 100, currency: "USD" })],
		});
		expect(r[0]?.amountLabel).toContain("$");
		expect(r[0]?.amountLabel).not.toContain("₹");
	});
	test("days override of 0 is honoured", () => {
		const p = { subscription_due: { days: 0 } };
		expect(run("2026-12-04", { recurring: [exp()] }, p)).toHaveLength(0);
		expect(run("2026-12-05", { recurring: [exp()] }, p)).toHaveLength(1);
	});
});

describe("bad currency codes", () => {
	test("formatAmount falls back instead of throwing", () => {
		expect(typeof formatAmount(100, "bogus")).toBe("string");
		expect(formatAmount(100, "bogus")).toContain("100");
	});
	test("expense with empty or invalid currency still reminds", () => {
		for (const currency of ["", "bogus"]) {
			const r = run("2026-12-04", { recurring: [exp({ currency })] });
			expect(r).toHaveLength(1);
			expect(r[0]?.amountLabel).toBeTruthy();
		}
	});
	test("holding with empty or invalid currency still reminds", () => {
		for (const currency of ["", "bogus"]) {
			const r = run("2026-12-04", {
				investments: [
					inv({ maturityDate: "2026-12-11", principal: 5, currency }),
				],
			});
			expect(r).toHaveLength(1);
			expect(r[0]?.amountLabel).toBeTruthy();
		}
	});
	test("empty holding currency defaults to INR", () => {
		const r = run("2026-12-04", {
			investments: [
				inv({ maturityDate: "2026-12-11", principal: 5, currency: "" }),
			],
		});
		expect(r[0]?.amountLabel).toContain("₹");
	});
	test("empty expense currency defaults to INR", () => {
		const r = run("2026-12-04", { recurring: [exp({ currency: "" })] });
		expect(r[0]?.amountLabel).toContain("₹");
	});
	test("bad currency does not throw with subscription kinds disabled", () => {
		const off = {
			subscription_due: { enabled: false },
			subscription_ending: { enabled: false },
		};
		expect(() =>
			run("2026-12-04", { recurring: [exp({ currency: "bogus" })] }, off),
		).not.toThrow();
	});
});

describe("subscription_ending", () => {
	test("fires within 7 days, not when past", () => {
		const r = run("2026-12-04", {
			recurring: [exp({ endDate: "2026-12-10", startDate: "2026-01-20" })],
		});
		expect(r).toHaveLength(1);
		expect(r[0]?.kind).toBe("subscription_ending");
		expect(r[0]?.key).toBe("subscription_ending:exp:1:2026-12-10");
		expect(r[0]?.title).toBe("Netflix ends in 6 days");
		expect(
			run("2026-12-04", {
				recurring: [exp({ endDate: "2026-12-03", startDate: "2026-01-20" })],
			}),
		).toHaveLength(0);
	});
	test("tomorrow and today copy", () => {
		const t = (today: string) =>
			run(today, {
				recurring: [exp({ endDate: "2026-12-10", startDate: "2026-01-20" })],
			})[0]?.title;
		expect(t("2026-12-09")).toBe("Netflix ends tomorrow");
		expect(t("2026-12-10")).toBe("Netflix ends today");
	});
});

describe("subscription_ending dates", () => {
	const e = (endDate: string) =>
		run("2026-12-04", { recurring: [exp({ endDate })] }).filter(
			(r) => r.kind === "subscription_ending",
		);
	test("DD/MM/YYYY endDate is normalised", () => {
		expect(e("10/12/2026")[0]?.key).toBe(
			"subscription_ending:exp:1:2026-12-10",
		);
		expect(e("10/12/2026")[0]?.title).toBe("Netflix ends in 6 days");
	});
	test("garbage endDate yields no reminder", () => {
		expect(e("whenever")).toHaveLength(0);
	});
});

describe("holding_maturing", () => {
	const m = (maturityDate: string, o: Partial<Investment> = {}) =>
		run("2026-12-04", { investments: [inv({ maturityDate, ...o })] });
	test("before and after maturity", () => {
		expect(m("2026-12-11")[0]?.title).toBe("Bond A matures in 7 days");
		expect(m("2026-12-11")[0]?.url).toBe("/plan?holding=h1");
		expect(m("2026-11-29")[0]?.title).toBe(
			"Bond A matured on 29 Nov — update it",
		);
		expect(m("2026-11-03")).toHaveLength(0);
	});
	test("someone else's holding says whose it is", () => {
		const theirs = (o: Partial<Investment & { ownerName: string }>) =>
			run("2026-12-04", {
				investments: [
					inv({ ownerId: "3", ownerName: "Asha", ...o } as Partial<Investment>),
				],
			});
		expect(theirs({ maturityDate: "2026-12-09" })[0]?.title).toBe(
			"Bond A (Asha) matures in 5 days",
		);
		expect(theirs({ maturityDate: "2026-11-29" })[0]?.title).toBe(
			"Bond A (Asha) matured on 29 Nov — update it",
		);
	});
	test("one that isn't in the plan opens on Tax, where it is listed", () => {
		expect(m("2026-12-11", { countsInPlan: false })[0]?.url).toBe(
			"/tax?holding=h1",
		);
	});
	test("status and auto_renew", () => {
		expect(m("2026-11-29", { status: "matured" })).toHaveLength(0);
		expect(m("2026-11-29", { active: false })).toHaveLength(0);
		expect(m("2026-12-02", { actionOnMaturity: "auto_renew" })).toHaveLength(0);
		expect(m("2026-12-06", { actionOnMaturity: "auto_renew" })).toHaveLength(1);
	});
	test("is a fix-lifecycle reminder (no dismiss)", () => {
		expect(m("2026-12-11")[0]?.lifecycle).toBe("fix");
		expect(KIND_SPECS.holding_maturing.lifecycle).toBe("fix");
	});
	test("DD/MM/YYYY maturityDate gets an ISO key and correct title", () => {
		const r = m("11/12/2026");
		expect(r[0]?.key).toBe("holding_maturing:inv:h1:2026-12-11");
		expect(r[0]?.dueDate).toBe("2026-12-11");
		expect(r[0]?.title).toBe("Bond A matures in 7 days");
		expect(m("29/11/2026")[0]?.title).toBe(
			"Bond A matured on 29 Nov — update it",
		);
	});
	test("garbage maturityDate yields no reminder", () => {
		expect(m("soon")).toHaveLength(0);
		expect(m("31/02/2026")).toHaveLength(0);
	});
	test("amount label prefers currentValue and holding currency", () => {
		const r = m("2026-12-11", {
			principal: 100,
			currentValue: 120,
			currency: "USD",
		});
		expect(r[0]?.amountLabel).toContain("$");
		expect(r[0]?.amountLabel).toContain("120");
	});
});

describe("holding_value_stale", () => {
	const s = (lastValuedOn: string | undefined, o: Partial<Investment> = {}) =>
		run("2026-12-04", {
			investments: [inv({ type: "equity", lastValuedOn, ...o })],
		});
	test("strictly older than 30 days", () => {
		const r = s("2026-11-03");
		expect(r).toHaveLength(1);
		expect(r[0]?.title).toBe("Update Bond A's value");
		expect(r[0]?.detail).toBe("Last updated 31 days ago");
		expect(r[0]?.key).toBe("holding_value_stale:inv:h1:2026-11-03");
		expect(s("2026-11-04")).toHaveLength(0);
		expect(s(undefined)).toHaveLength(0);
	});
	test("type and source filters", () => {
		expect(s("2026-09-01", { type: "bond" })).toHaveLength(0);
		expect(s("2026-09-01", { valuationSource: "nav_api" })).toHaveLength(0);
	});
	test("matured or inactive holdings do not fire", () => {
		expect(s("2026-09-01", { status: "matured" })).toHaveLength(0);
		expect(s("2026-09-01", { active: false })).toHaveLength(0);
	});
	test("key changes with lastValuedOn", () => {
		expect(s("2026-11-01")[0]?.key).not.toBe(s("2026-11-02")[0]?.key);
	});
});

describe("statement_import_due", () => {
	test("fires when older than 35 days", () => {
		const r = run("2026-12-04", { newestTxnDate: "2026-10-29" });
		expect(r).toHaveLength(1);
		expect(r[0]?.title).toBe("Import a new statement");
		expect(r[0]?.detail).toBe("Newest transaction is 36 days old");
		expect(r[0]?.key).toBe("statement_import_due:2026-10-29");
		expect(r[0]?.url).toBe("/import");
		expect(run("2026-12-04", { newestTxnDate: "2026-10-30" })).toHaveLength(0);
		expect(run("2026-12-04", { newestTxnDate: null })).toHaveLength(0);
	});
});

describe("computeReminders", () => {
	test("disabled kind yields nothing", () => {
		expect(
			run(
				"2026-12-04",
				{ recurring: [exp()] },
				{ subscription_due: { enabled: false } },
			),
		).toHaveLength(0);
	});
	test("sorted by dueDate, undated last", () => {
		const r = run(
			"2026-12-04",
			{
				recurring: [
					exp({ id: "a", startDate: "2026-01-07" }),
					exp({ id: "b" }),
				],
				newestTxnDate: "2026-10-01",
			},
			{ subscription_due: { days: 5 } },
		);
		expect(r.map((x) => x.kind)).toEqual([
			"subscription_due",
			"subscription_due",
			"statement_import_due",
		]);
		expect(r[0]?.dueDate).toBe("2026-12-05");
	});
});

describe("helpers", () => {
	test("hasScheduledReminder", () => {
		expect(hasScheduledReminder(exp(), "2026-12-04")).toBe(true);
		expect(hasScheduledReminder(exp({ remind: false }), "2026-12-04")).toBe(
			false,
		);
		expect(hasScheduledReminder(exp({ amount: 0 }), "2026-12-04")).toBe(false);
		expect(
			hasScheduledReminder(exp({ startDate: undefined }), "2026-12-04"),
		).toBe(false);
		expect(
			hasScheduledReminder(exp({ endDate: "2026-11-30" }), "2026-12-04"),
		).toBe(false);
	});
	test("formatAmount", () => {
		expect(formatAmount(1500, "INR")).toContain("₹");
		expect(formatAmount(1500, "INR")).toContain("1,500");
	});
});

describe("hasScheduledReminder with only an end date", () => {
	test("an undated expense with a future end date is scheduled", () => {
		expect(
			hasScheduledReminder(
				exp({ startDate: undefined, endDate: "2026-12-20" }),
				"2026-12-04",
			),
		).toBe(true);
		expect(
			hasScheduledReminder(
				exp({ startDate: undefined, endDate: "2026-11-20" }),
				"2026-12-04",
			),
		).toBe(false);
	});
});

describe("cards", () => {
	const card = (o: Partial<ReminderCard> = {}): ReminderCard => ({
		id: "1",
		name: "Card A",
		...o,
	});

	test("a bill, from three days before it is due", () => {
		const cards = [card({ billDue: "2027-01-01" })];
		expect(run("2026-12-29", { cards })).toEqual([
			{
				kind: "card_bill_due",
				key: "card_bill_due:card:1:2027-01-01",
				lifecycle: "date",
				title: "Card A bill is due in 3 days",
				dueDate: "2027-01-01",
				url: "/cards?card=1",
			},
		]);
		expect(run("2026-12-28", { cards })).toEqual([]);
		expect(run("2026-12-31", { cards })[0]?.title).toBe(
			"Card A bill is due tomorrow",
		);
		expect(run("2027-01-01", { cards })[0]?.title).toBe(
			"Card A bill is due today",
		);
	});

	test("a yearly fee, from thirty days before it renews", () => {
		const cards = [
			card({
				fee: { amount: 590, renewsOn: "2027-01-31", waiver: "spend 2L" },
			}),
		];
		expect(run("2027-01-01", { cards })).toEqual([
			{
				kind: "card_fee_due",
				key: "card_fee_due:card:1:2027-01-31",
				lifecycle: "date",
				title: "Card A renews in 30 days",
				detail: "Fee waiver: spend 2L",
				amountLabel: "₹590",
				dueDate: "2027-01-31",
				url: "/cards?card=1",
			},
		]);
		expect(run("2026-12-31", { cards })).toEqual([]);
	});

	test("either can be switched off, or given other days", () => {
		const cards = [
			card({
				billDue: "2027-01-01",
				fee: { amount: 590, renewsOn: "2027-01-01" },
			}),
		];
		const kinds = (prefs: object) =>
			run("2027-01-01", { cards }, prefs).map((r) => r.kind);
		expect(kinds({ card_bill_due: { enabled: false } })).toEqual([
			"card_fee_due",
		]);
		expect(kinds({ card_fee_due: { enabled: false } })).toEqual([
			"card_bill_due",
		]);
		expect(
			run("2026-12-25", { cards }, { card_bill_due: { days: 7 } }).map(
				(r) => r.kind,
			),
		).toContain("card_bill_due");
	});
});
