import { describe, expect, test } from "bun:test";
import {
	daysBetween,
	type NetworthLog,
	networthSeries,
	partChanges,
	stepGrowth,
	withToday,
} from "./networth";

describe("daysBetween", () => {
	test("counts whole days, date-only (no TZ drift)", () => {
		expect(daysBetween("2024-01-01", "2024-04-01")).toBe(91); // 2024 is a leap year
		expect(daysBetween("2025-07-07", "2025-07-21")).toBe(14);
		expect(daysBetween("2025-03-31", "2025-04-02")).toBe(2);
	});

	test("null on unparseable input", () => {
		expect(daysBetween("nope", "2024-01-01")).toBeNull();
	});
});

describe("stepGrowth (simple annualisation)", () => {
	test("reproduces the sheet's Growth column", () => {
		// 3.80L → 3.90L over 91 days → the sheet's ~10.5%
		expect(
			stepGrowth(
				{ value: 3_800_000, asOf: "2024-01-01" },
				{ value: 3_900_000, asOf: "2024-04-01" },
			),
		).toBeCloseTo(0.1056, 3);
		// a 2-day +₹40k jump reads as a big annualised swing (simple, not compressed by compounding)
		expect(
			stepGrowth(
				{ value: 4_085_836, asOf: "2024-11-03" },
				{ value: 4_125_836, asOf: "2024-11-05" },
			),
		).toBeCloseTo(1.7866, 3);
		// a drop annualises negative
		expect(
			stepGrowth(
				{ value: 5_350_696, asOf: "2025-07-07" },
				{ value: 5_277_696, asOf: "2025-07-21" },
			),
		).toBeCloseTo(-0.3557, 3);
	});

	test("null when the gap is non-positive or the base is zero", () => {
		const p = { value: 100, asOf: "2025-01-01" };
		expect(stepGrowth(p, { value: 200, asOf: "2025-01-01" })).toBeNull();
		expect(
			stepGrowth(
				{ value: 0, asOf: "2025-01-01" },
				{ value: 5, asOf: "2025-02-01" },
			),
		).toBeNull();
	});
});

describe("networthSeries", () => {
	const logs: NetworthLog[] = [
		{ asOf: "2025-07-21", value: 5_277_696 },
		{ asOf: "2024-01-01", value: 3_800_000 }, // out of order on purpose
		{ asOf: "2026-01-05", value: 5_991_309 },
	];

	test("sorts chronologically; first point has null growth", () => {
		const s = networthSeries(logs);
		expect(s.points.map((p) => p.asOf)).toEqual([
			"2024-01-01",
			"2025-07-21",
			"2026-01-05",
		]);
		expect(s.points[0]?.growth).toBeNull();
		expect(s.points[0]?.days).toBeNull();
		expect(s.points[1]?.growth).not.toBeNull();
	});

	test("headline compound CAGR spans first → latest", () => {
		const s = networthSeries(logs);
		expect(s.first).toBe(3_800_000);
		expect(s.latest).toBe(5_991_309);
		expect(s.change).toBe(2_191_309);
		// (5_991_309/3_800_000)^(365/735) − 1 ≈ 0.2537
		expect(s.cagr).toBeCloseTo(0.2537, 3);
	});

	test("empty and single-point series degrade gracefully", () => {
		expect(networthSeries([])).toMatchObject({
			points: [],
			first: null,
			latest: null,
			cagr: null,
		});
		const one = networthSeries([{ asOf: "2025-01-01", value: 100 }]);
		expect(one.points).toHaveLength(1);
		expect(one.cagr).toBeNull();
		expect(one.change).toBe(0);
	});
});

describe("withToday (the live value on the end of the log)", () => {
	const logs: NetworthLog[] = [
		{ id: 1, asOf: "2026-01-05", value: 6_000_000 },
		{ id: 2, asOf: "2026-11-20", value: 7_500_000 },
	];

	test("adds today as the last point, marked live", () => {
		const out = withToday(logs, { asOf: "2026-12-23", value: 7_400_000 });
		expect(out).toHaveLength(3);
		expect(out.at(-1)).toEqual({
			asOf: "2026-12-23",
			value: 7_400_000,
			live: true,
		});
		expect(logs).toHaveLength(2);
	});

	test("the headline growth then runs to today", () => {
		const s = networthSeries(
			withToday(logs, { asOf: "2026-12-23", value: 7_400_000 }),
		);
		expect(s.latest).toBe(7_400_000);
		expect(s.change).toBe(1_400_000);
		expect(s.points.at(-1)?.live).toBe(true);
	});

	test("an entry already logged today at the same rupee is left as it is", () => {
		const out = withToday(logs, { asOf: "2026-11-20", value: 7_500_000.4 });
		expect(out).toEqual(logs);
	});

	test("an entry logged today at another value gives way to the live one", () => {
		const out = withToday(logs, { asOf: "2026-11-20", value: 7_450_000 });
		expect(out.map((p) => p.value)).toEqual([6_000_000, 7_450_000]);
		expect(out.at(-1)?.live).toBe(true);
	});

	test("today stays last when the newest log is a day ahead of the server's clock", () => {
		const out = withToday(logs, { asOf: "2026-11-19", value: 7_450_000 });
		expect(out.map((p) => p.asOf)).toEqual(["2026-01-05", "2026-11-20"]);
		expect(out.at(-1)?.value).toBe(7_450_000);
	});

	test("an empty log is just today", () => {
		expect(withToday([], { asOf: "2026-12-23", value: 5 })).toEqual([
			{ asOf: "2026-12-23", value: 5, live: true },
		]);
	});
});

describe("change and monthly pace", () => {
	const s = networthSeries([
		{ asOf: "2026-01-05", value: 5_991_309 },
		{ asOf: "2026-07-19", value: 6_962_056 },
		{ asOf: "2026-08-20", value: 7_106_911 },
		{ asOf: "2026-08-30", value: 7_100_911 },
	]);

	test("the change is plain rupees since the previous entry", () => {
		expect(s.points.map((p) => p.change)).toEqual([
			null,
			970_747,
			144_855,
			-6_000,
		]);
	});

	test("pace puts gaps of different lengths on one monthly scale", () => {
		expect(s.points[0]?.pace).toBeNull();
		expect(s.points[1]?.pace).toBeCloseTo((970_747 / 195) * (365 / 12), 2);
		expect(s.points[2]?.pace).toBeCloseTo((144_855 / 32) * (365 / 12), 2);
		expect(s.points[3]?.pace).toBeCloseTo(-18_250, 2);
	});
});

describe("partChanges (why it moved)", () => {
	const prev = [
		{ name: "Bonds", kind: "holding" as const, value: 1_600_000 },
		{ name: "Gold", kind: "holding" as const, value: 50_000 },
		{ name: "Bank", kind: "bank" as const, value: 20_000 },
	];
	const curr = [
		{ name: "Bonds", kind: "holding" as const, value: 1_610_000 },
		{ name: "Savings", kind: "holding" as const, value: 157_000 },
		{ name: "Bank", kind: "bank" as const, value: 12_000 },
	];

	test("biggest mover first; a new part and a gone one both count in full", () => {
		expect(partChanges(curr, prev)).toEqual([
			{ name: "Savings", kind: "holding", value: 157_000, change: 157_000 },
			{ name: "Gold", kind: "holding", value: 0, change: -50_000 },
			{ name: "Bonds", kind: "holding", value: 1_610_000, change: 10_000 },
			{ name: "Bank", kind: "bank", value: 12_000, change: -8_000 },
		]);
	});

	test("with no earlier breakdown there is no change to give, so largest first", () => {
		const out = partChanges(curr, undefined);
		expect(out.map((p) => p.name)).toEqual(["Bonds", "Savings", "Bank"]);
		expect(out.every((p) => p.change === null)).toBe(true);
	});

	test("a holding called Bank is not the bank", () => {
		const out = partChanges(
			[{ name: "Bank", kind: "holding", value: 5 }],
			[{ name: "Bank", kind: "bank", value: 5 }],
		);
		expect(out).toHaveLength(2);
	});
});
