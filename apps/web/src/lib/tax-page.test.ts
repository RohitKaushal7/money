import { describe, expect, test } from "bun:test";
import type { ForecastHolding, ForecastPerson } from "@money/shared";
import {
	byMaturity,
	causes,
	likelyBy,
	maturingSoon,
	openItems,
	placeOf,
	searchOf,
	tabsFor,
	whenToPay,
} from "./tax-page";

const FY = "FY2026-27";

describe("the address", () => {
	test("keeps what it knows and drops the rest", () => {
		expect(
			searchOf({ tab: "checks", fy: "FY2025-26", who: 1, holding: 7, x: 1 }),
		).toEqual({ tab: "checks", fy: "FY2025-26", who: "1", holding: "7" });
		expect(
			searchOf({ tab: "overview", fy: "2026", who: "someone", holding: "" }),
		).toEqual({});
		expect(searchOf({ who: "everyone" })).toEqual({ who: "everyone" });
	});

	const place = (search: Parameters<typeof placeOf>[0]) =>
		placeOf(search, { thisFy: FY, years: ["FY2025-26", FY], people: ["1"] });
	test("nothing said: this year's overview, the owner's", () => {
		expect(place({})).toEqual({ fy: FY, tab: "overview", who: "me" });
	});
	test("a tab the year doesn't have, a year the app doesn't, a person who is gone", () => {
		expect(place({ tab: "holdings", fy: "FY2025-26" })).toMatchObject({
			fy: "FY2025-26",
			tab: "overview",
		});
		expect(place({ tab: "checks", fy: "FY2019-20" })).toMatchObject({
			fy: FY,
			tab: "checks",
		});
		expect(place({ tab: "holdings", who: "9" })).toMatchObject({ who: "me" });
	});
	test("everyone is for holdings only", () => {
		expect(place({ tab: "holdings", who: "everyone" }).who).toBe("everyone");
		expect(place({ tab: "checks", who: "everyone" }).who).toBe("me");
		expect(place({ tab: "checks", who: "1" }).who).toBe("1");
	});
	test("a holding's link opens this year's holdings, whatever else it says", () => {
		expect(
			place({ holding: "7", fy: "FY2025-26", tab: "regime" }),
		).toMatchObject({ fy: FY, tab: "holdings" });
	});
	test("a past year has no holdings", () => {
		expect(tabsFor(FY, FY)).toEqual([
			"overview",
			"holdings",
			"checks",
			"regime",
		]);
		expect(tabsFor("FY2025-26", FY)).toEqual(["overview", "checks", "regime"]);
	});
});

describe("whenToPay", () => {
	const when = (left: number, today: string, likely: number | null = null) =>
		whenToPay({ left, likely, today, fy: FY });
	test("counts down to 15 March", () => {
		expect(when(82204, "2026-12-27")).toEqual({
			tone: "due",
			text: "By 15 March",
			days: 78,
		});
		expect(when(10000, "2027-03-14")).toEqual({
			tone: "due",
			text: "By 15 March",
			days: 1,
		});
		expect(when(10000, "2027-03-15")).toEqual({
			tone: "due",
			text: "By 15 March",
			days: 0,
		});
	});
	test("an estimate never cancels the date, it only adds a condition", () => {
		expect(when(12000, "2026-12-27", 4000)).toEqual({
			tone: "due",
			text: "By 15 March, if ₹10,000 or more is still left then",
			days: 78,
		});
		expect(when(12000, "2026-12-27", 2000)?.text).toBe("By 15 March");
	});
	test("late, small and nothing", () => {
		expect(when(10000, "2027-03-16")).toEqual({
			tone: "late",
			text: "Was due 15 March. Pay it before 31 March to keep interest down.",
		});
		expect(when(9999, "2027-03-16")).toEqual({
			tone: "small",
			text: "No advance tax needed under ₹10,000. Pay it when you file.",
		});
		expect(when(0, "2026-12-27")).toBeNull();
	});
});

test("likelyBy rounds, hides a trifle and never passes what is left", () => {
	expect(likelyBy(5478, 82204)).toEqual({ more: 5500, after: 76700 });
	expect(likelyBy(499, 82204)).toBeNull();
	expect(likelyBy(null, 82204)).toBeNull();
	expect(likelyBy(9000, 3000)).toEqual({ more: 3000, after: 0 });
	expect(likelyBy(5000, 0)).toBeNull();
});

const h = (o: Partial<ForecastHolding>): ForecastHolding => ({
	id: "1",
	name: "A",
	type: "bond",
	group: null,
	value: 1,
	status: "live",
	countsInPlan: true,
	taxFree: false,
	clubbed: false,
	yearlyIncome: 100,
	tax: 30,
	...o,
});
const person = (
	holdings: ForecastHolding[],
	o: Partial<ForecastPerson> = {},
): ForecastPerson => ({
	id: null,
	name: null,
	taxable: 0,
	taxFree: 0,
	tax: 0,
	rate: 0,
	room: null,
	holdings,
	...o,
});

describe("causes", () => {
	const groups = (n: number) =>
		Array.from({ length: n }, (_, i) =>
			h({ id: String(i), group: `G${i}`, tax: 100 - i }),
		);
	test("groups by tax, the rest together, and what isn't in the holdings", () => {
		expect(
			causes([person(groups(3))], 400).map((c) => [c.label, c.tax]),
		).toEqual([
			["G0", 100],
			["G1", 99],
			["G2", 98],
			["Not in your holdings", 103],
		]);
		expect(
			causes([person(groups(6))], 585).map((c) => [c.label, c.tax]),
		).toEqual([
			["G0", 100],
			["G1", 99],
			["G2", 98],
			["G3", 97],
			["2 others", 191],
		]);
	});
	test("a rupee of rounding isn't a cause, and nothing taxable is an empty list", () => {
		expect(causes([person([h({ tax: 30 })])], 30.6)).toHaveLength(1);
		expect(causes([person([h({ taxFree: true })])], null)).toEqual([]);
	});
});

test("openItems counts what is left to settle", () => {
	const p = (status: string) => ({ status }) as never;
	expect(
		openItems({
			payers: [
				p("linked"),
				p("suggested"),
				p("unmatched"),
				p("ignored"),
				p("not_compared"),
			],
			missing: [{ id: "1", name: "Z" }],
		}),
	).toEqual({ suggested: 1, unmatched: 1, missing: 1, total: 3 });
	expect(openItems(null).total).toBe(0);
});

test("maturingSoon: the owner's own taxable ones, within the days, soonest first", () => {
	const list = [
		h({ id: "late", maturityDate: "2027-03-01" }),
		h({ id: "b", maturityDate: "2027-02-25" }),
		h({ id: "a", maturityDate: "2027-01-23" }),
		h({ id: "free", maturityDate: "2027-01-01", taxFree: true }),
		h({ id: "open" }),
		h({
			id: "past",
			maturityDate: "2026-12-01",
			status: "matured",
			yearlyIncome: null,
		}),
	];
	expect(maturingSoon(list, "2026-12-27").map((x) => x.id)).toEqual(["a", "b"]);
	expect(byMaturity(list).map((x) => x.id)).toEqual([
		"past",
		"free",
		"a",
		"b",
		"late",
		"open",
	]);
});
