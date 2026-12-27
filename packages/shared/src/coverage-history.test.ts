import { describe, expect, test } from "bun:test";
import {
	asOfFor,
	monthEnd,
	monthOf,
	overlayTaxFields,
} from "./coverage-history";
import { coverageLadder } from "./plan";
import type { Investment } from "./types";

function inv(partial: Partial<Investment>): Investment {
	return {
		id: "i1",
		name: "test",
		type: "bond",
		incomeClass: "income",
		valuationSource: "manual",
		isPassiveIncomeSource: true,
		active: true,
		...partial,
	};
}

describe("monthEnd", () => {
	test("31-, 30- and 28-day months", () => {
		expect(monthEnd("2026-01")).toBe("2026-01-31");
		expect(monthEnd("2026-04")).toBe("2026-04-30");
		expect(monthEnd("2025-02")).toBe("2025-02-28");
	});

	test("leap February", () => {
		expect(monthEnd("2024-02")).toBe("2024-02-29");
	});

	test("December does not roll into the next year", () => {
		expect(monthEnd("2026-12")).toBe("2026-12-31");
	});

	test("malformed input is rejected rather than guessed", () => {
		expect(monthEnd("2026-13")).toBeNull();
		expect(monthEnd("2026-00")).toBeNull();
		expect(monthEnd("nonsense")).toBeNull();
	});
});

describe("asOfFor", () => {
	test("a past month is evaluated at its own month-end", () => {
		expect(asOfFor("2026-03", "2026-07-21")).toBe("2026-03-31");
	});

	test("the current month is evaluated at today, not a future month-end", () => {
		expect(asOfFor("2026-07", "2026-07-21")).toBe("2026-07-21");
	});

	test("today on the last day of the month is still today", () => {
		expect(asOfFor("2026-07", "2026-07-31")).toBe("2026-07-31");
	});

	test("malformed month falls back to today rather than throwing", () => {
		expect(asOfFor("garbage", "2026-07-21")).toBe("2026-07-21");
	});
});

describe("monthOf", () => {
	test("formats as YYYY-MM", () => {
		expect(monthOf(new Date("2026-07-21T10:00:00Z"))).toBe("2026-07");
	});
});

/**
 * The reason `asOfFor` exists. `coverageLadder` drops matured holdings, so replaying history with today's
 * date would retroactively erase everything that has since matured — making the past look poorer than it
 * was and inventing an upward trend out of nothing. This is the regression that guards the KPI's honesty.
 */
describe("replaying a month that contained a since-matured holding", () => {
	const holding = inv({
		principal: 100_000,
		annualRate: 0.12,
		payout: "cash",
		maturityDate: "2026-05-31",
	});
	const today = "2026-07-21";

	test("the holding still counts in a month when it was live", () => {
		const ladder = coverageLadder({
			investments: [holding],
			recurring: [],
			today: asOfFor("2026-03", today),
		});
		expect(ladder.total.income).toBeGreaterThan(0);
	});

	test("and correctly stops counting after it matured", () => {
		const ladder = coverageLadder({
			investments: [holding],
			recurring: [],
			today: asOfFor("2026-06", today),
		});
		expect(ladder.total.income).toBe(0);
	});

	test("naively replaying with today would have erased the live month", () => {
		const naive = coverageLadder({
			investments: [holding],
			recurring: [],
			today,
		});
		expect(naive.total.income).toBe(0); // the bug asOfFor prevents
	});
});

describe("overlayTaxFields", () => {
	const one = (snapshot: Partial<Investment>, current: Investment[]) => {
		const [out] = overlayTaxFields([inv({ id: "old", ...snapshot })], current);
		return { taxFree: out?.taxFree, ownerId: out?.ownerId };
	};

	test("a holding that still exists takes its tax status from today", () => {
		expect(
			one({ taxFree: false }, [
				inv({ id: "old", taxFree: true, ownerId: "7" }),
			]),
		).toEqual({ taxFree: true, ownerId: "7" });
		// back in the owner's name: the snapshot's old owner must not linger
		expect(
			one({ taxFree: true, ownerId: "7" }, [
				inv({ id: "old", taxFree: false }),
			]),
		).toEqual({ taxFree: false, ownerId: undefined });
	});

	test("one that is gone keeps what the snapshot recorded", () => {
		expect(
			one({ taxFree: true, ownerId: "7", group: "G" }, [
				inv({ id: "x", group: "G", taxFree: false }),
			]),
		).toEqual({ taxFree: true, ownerId: "7" });
	});

	test("one that is gone and predates the setting follows its group, if the group agrees", () => {
		const g = (id: string, taxFree: boolean) =>
			inv({ id, group: "G", taxFree });
		expect(one({ group: "G" }, [g("x", true), g("y", true)]).taxFree).toBe(
			true,
		);
		expect(one({ group: "G" }, [g("x", true), g("y", false)]).taxFree).toBe(
			false,
		);
		expect(one({ group: "H" }, [g("x", true)]).taxFree).toBe(false);
		expect(one({}, [g("x", true)])).toEqual({
			taxFree: false,
			ownerId: undefined,
		});
	});

	test("someone else's own money in the same group says nothing about the owner's", () => {
		const theirs = inv({
			id: "x",
			group: "G",
			ownerId: "7",
			taxFree: true,
			countsInPlan: false,
		});
		expect(one({ group: "G" }, [theirs])).toEqual({
			taxFree: false,
			ownerId: undefined,
		});
	});

	test("what counted that month is history, and stays", () => {
		const [out] = overlayTaxFields(
			[inv({ id: "old" })],
			[inv({ id: "old", taxFree: true, countsInPlan: false })],
		);
		expect(out?.countsInPlan).toBeUndefined();
	});
});
