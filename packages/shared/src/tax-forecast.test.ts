import { describe, expect, test } from "bun:test";
import type { Person } from "./people";
import { compareRegimes, ZERO_CG, ZERO_DEDUCTIONS } from "./tax";
import { kpiTaxRate, type TaxForecast, taxForecast } from "./tax-forecast";
import type { Investment } from "./types";

/** Every extra rupee on top of this salary is taxed at 31.2%. */
const me = {
	inputs: {
		salary: 3_000_000,
		otherIncome: 999_999, // replaced by the holdings' income, never added to it
		capitalGains: { ...ZERO_CG },
		deductions: { ...ZERO_DEDUCTIONS },
	},
	regime: "new" as const,
};

let n = 0;
const holding = (over: Partial<Investment>): Investment => ({
	id: `h${++n}`,
	name: "Holding",
	type: "fd",
	incomeClass: "income",
	valuationSource: "manual",
	isPassiveIncomeSource: true,
	active: true,
	...over,
});
const fd = holding({ id: "fd", currentValue: 1_000_000, annualRate: 0.1 });
const bond = holding({
	id: "bond",
	type: "bond",
	currentValue: 500_000,
	annualRate: 0.12,
});
const a: Person = { id: "a", name: "Asha", relation: "parent" };

const run = (
	investments: Investment[],
	people: Person[] = [],
	over: Partial<Parameters<typeof taxForecast>[0]> = {},
): TaxForecast =>
	taxForecast({
		investments,
		people,
		me,
		rulesFy: "FY2026-27",
		fyStartYear: 2026,
		today: "2026-12-27",
		...over,
	});
const of = (f: TaxForecast, id: string | null) => {
	const p = f.people.find((x) => x.id === id);
	if (!p) throw new Error(`no person ${id}`);
	return p;
};
const row = (f: TaxForecast, id: string) => {
	const h = f.people.flatMap((p) => p.holdings).find((x) => x.id === id);
	if (!h) throw new Error(`no holding ${id}`);
	return h;
};

describe("the owner's tax on holdings", () => {
	test("is what they add on top of the salary, split by income", () => {
		const f = run([fd, bond]);
		const mine = of(f, null);
		expect(mine.taxable).toBeCloseTo(160_000, 2);
		expect(mine.tax).toBeCloseTo(49_920, 2);
		expect(row(f, "fd").yearlyIncome).toBeCloseTo(100_000, 2);
		expect(row(f, "fd").tax).toBeCloseTo(31_200, 2);
		expect(row(f, "bond").tax).toBeCloseTo(18_720, 2);
		expect(mine.rate).toBeCloseTo(0.312, 6);
		expect(mine.room).toBeNull();
	});

	test("a tax-free holding costs nothing and is counted apart", () => {
		const f = run([
			fd,
			holding({
				id: "ppf",
				currentValue: 500_000,
				annualRate: 0.07,
				taxFree: true,
			}),
		]);
		expect(of(f, null).taxable).toBeCloseTo(100_000, 2);
		expect(of(f, null).taxFree).toBeCloseTo(35_000, 2);
		expect(row(f, "ppf").tax).toBe(0);
	});

	test("covers the owner's own holdings that aren't counted in the plan", () => {
		const f = run([{ ...fd, countsInPlan: false }]);
		expect(of(f, null).tax).toBeCloseTo(31_200, 2);
		expect(row(f, "fd").countsInPlan).toBe(false);
	});

	test("uses the cheaper regime when none is chosen", () => {
		const f = run([fd], [], { me: { ...me, regime: null } });
		expect(of(f, null).tax).toBeCloseTo(31_200, 2);
	});
});

describe("another person's tax", () => {
	const theirs = holding({
		id: "t",
		ownerId: "a",
		currentValue: 2_000_000,
		annualRate: 0.07,
	});

	test("is nil under the limit, with the room left against both limits", () => {
		const p = of(run([theirs], [a]), "a");
		expect(p.taxable).toBeCloseTo(140_000, 2);
		expect(p.tax).toBe(0);
		expect(p.rate).toBe(0);
		expect(p.room?.noTds.limit).toBe(400_000);
		expect(p.room?.noTds.left).toBeCloseTo(260_000, 2);
		expect(p.room?.noTax.limit).toBe(1_200_000);
		expect(p.room?.noTax.left).toBeCloseTo(1_060_000, 2);
		expect(p.room?.returnAbove).toBe(400_000);
	});

	test("starts past ₹12L, on their income alone", () => {
		const big = { ...theirs, currentValue: 15_000_000, annualRate: 0.1 };
		const p = of(run([big], [a]), "a");
		expect(p.tax).toBeCloseTo(109_200, 2);
		expect(p.rate).toBeCloseTo(0.0728, 6);
		expect(p.room?.noTds.left).toBe(0);
		expect(p.room?.noTax.left).toBe(0);
	});

	test("from 60, TDS can be stopped all the way to the no-tax limit", () => {
		const limit = (birthYear?: number) =>
			of(run([], [{ ...a, birthYear }]), "a").room?.noTds.limit;
		expect(limit(1966)).toBe(1_200_000);
		expect(limit(1967)).toBe(400_000);
		expect(limit(undefined)).toBe(400_000);
		expect(
			of(run([], [{ ...a, birthYear: 1950 }]), "a").room?.returnAbove,
		).toBe(400_000);
	});
});

describe("what if someone else held it", () => {
	test("moves the income, and the total shows the saving", () => {
		const theirs = holding({
			id: "t2",
			ownerId: "a",
			currentValue: 2_000_000,
			annualRate: 0.07,
		});
		const all = [fd, bond, theirs];
		const before = run(all, [a]);
		const after = run(all, [a], { moves: [{ holdingId: "fd", ownerId: "a" }] });
		expect(of(after, null).tax).toBeCloseTo(18_720, 2);
		expect(of(after, "a").taxable).toBeCloseTo(240_000, 2);
		expect(before.totalTax - after.totalTax).toBeCloseTo(31_200, 2);
		expect(of(after, "a").holdings.map((h) => h.id)).toContain("fd");
		// nothing passed in was changed
		expect(fd.ownerId).toBeUndefined();
		expect(run(all, [a])).toEqual(before);
	});

	test("saves nothing with a spouse: it is still the owner's income", () => {
		const s: Person = { id: "s", name: "Sam", relation: "spouse" };
		const before = run([fd], [s]);
		const after = run([fd], [s], {
			moves: [{ holdingId: "fd", ownerId: "s" }],
		});
		expect(after.totalTax).toBeCloseTo(before.totalTax, 6);
		expect(of(after, "s").holdings[0]).toMatchObject({
			id: "fd",
			clubbed: true,
		});
		expect(of(after, "s").tax).toBe(0);
		expect(of(after, null).tax).toBeCloseTo(31_200, 2);
	});
});

test("a saving counts the whole tax, even when the move changes the cheaper regime", () => {
	// deductions near break-even: with the interest one regime wins, without it the other
	const inputs = {
		salary: 1_300_000,
		otherIncome: 0,
		capitalGains: { ...ZERO_CG },
		deductions: {
			s80c: 150_000,
			s80d: 25_000,
			s80tta: 0,
			s80dd: 0,
			hra: 400_000,
		},
	};
	const over = { me: { inputs, regime: null } };
	const before = run([fd], [a], over);
	const after = run([fd], [a], {
		...over,
		moves: [{ holdingId: "fd", ownerId: "a" }],
	});
	const bill = (otherIncome: number) => {
		const c = compareRegimes({ ...inputs, otherIncome }, "FY2026-27");
		return Math.min(c.old.totalTax, c.new.totalTax);
	};
	expect(before.wholeTax - after.wholeTax).toBeCloseTo(
		bill(100_000) - bill(0),
		2,
	);
	// the difference between the two holdings figures alone would be wrong here
	expect(before.totalTax - after.totalTax).not.toBeCloseTo(
		bill(100_000) - bill(0),
		0,
	);
});

describe("the figures hold together", () => {
	test("holding taxes add up to each person's tax", () => {
		const people: Person[] = [
			a,
			{ id: "b", name: "Ben", relation: "sibling" },
			{ id: "s", name: "Sam", relation: "spouse" },
		];
		const f = run(
			[
				fd,
				bond,
				holding({ ownerId: "s", currentValue: 300_000, annualRate: 0.08 }),
				holding({ ownerId: "a", currentValue: 9_000_000, annualRate: 0.09 }),
				holding({ ownerId: "a", currentValue: 7_000_000, annualRate: 0.08 }),
				holding({ ownerId: "b", currentValue: 15_000_000, annualRate: 0.1 }),
			],
			people,
		);
		const falls = (id: string | null) =>
			f.people
				.flatMap((p) =>
					p.holdings.map((h) =>
						(h.clubbed ? null : p.id) === id ? (h.tax ?? 0) : 0,
					),
				)
				.reduce((x, y) => x + y, 0);
		for (const id of [null, "a", "b", "s"]) {
			expect(falls(id)).toBeCloseTo(of(f, id).tax, 2);
		}
		expect(of(f, null).tax).toBeGreaterThan(0);
		expect(of(f, "a").tax).toBeGreaterThan(0);
		expect(f.totalTax).toBeCloseTo(
			f.people.reduce((x, p) => x + p.tax, 0),
			2,
		);
	});

	test("a holding with no rate and no monthly figure is ₹0, never NaN", () => {
		const f = run(
			[holding({ id: "bare" }), holding({ id: "bare2", ownerId: "a" })],
			[a],
		);
		expect(row(f, "bare")).toMatchObject({ value: 0, yearlyIncome: 0, tax: 0 });
		// JSON writes NaN as null, so look at the numbers themselves
		for (const p of f.people) {
			for (const v of [p.taxable, p.taxFree, p.tax, p.rate]) {
				expect(Number.isFinite(v)).toBe(true);
			}
		}
	});

	test("matured, inactive and growth holdings are listed without a forecast", () => {
		const f = run([
			holding({
				id: "old",
				currentValue: 1,
				annualRate: 0.1,
				maturityDate: "2026-12-01",
			}),
			holding({ id: "off", currentValue: 1, annualRate: 0.1, active: false }),
			holding({
				id: "mf",
				type: "mutual_fund",
				incomeClass: "growth",
				currentValue: 1,
				annualRate: 0.1,
			}),
		]);
		expect(row(f, "old")).toMatchObject({
			status: "matured",
			yearlyIncome: null,
			tax: null,
		});
		expect(row(f, "off")).toMatchObject({
			status: "inactive",
			yearlyIncome: null,
			tax: null,
		});
		expect(row(f, "mf")).toMatchObject({
			status: "live",
			yearlyIncome: null,
			tax: null,
		});
		expect(f.totalTax).toBe(0);
	});

	test("the owner comes first, and an owner who is gone is shown as unknown", () => {
		const f = run(
			[
				holding({
					id: "lost",
					ownerId: "zz",
					currentValue: 100_000,
					annualRate: 0.1,
				}),
			],
			[a],
		);
		expect(f.people.map((p) => [p.id, p.name])).toEqual([
			[null, null],
			["a", "Asha"],
			["zz", "Unknown person"],
		]);
		expect(of(f, null).tax).toBe(0);
	});
});

describe("the after-tax KPI's rate for a holding", () => {
	const big = holding({
		id: "big",
		ownerId: "a",
		currentValue: 15_000_000,
		annualRate: 0.1,
	});
	const ctx = { people: [a], meRate: 0.3, forecast: run([big], [a]) };

	test("is nil when tax-free, the owner's for the owner's, theirs for theirs", () => {
		expect(kpiTaxRate({ ...fd, taxFree: true }, ctx)).toBe(0);
		expect(kpiTaxRate({ ...big, taxFree: true }, ctx)).toBe(0);
		expect(kpiTaxRate(fd, ctx)).toBe(0.3);
		expect(kpiTaxRate(big, ctx)).toBeCloseTo(0.0728, 6);
	});

	test("falls back to the owner's when theirs can't be known", () => {
		expect(kpiTaxRate(big, { ...ctx, forecast: null })).toBe(0.3);
		expect(kpiTaxRate({ ...big, ownerId: "zz" }, ctx)).toBe(0.3);
	});
});
