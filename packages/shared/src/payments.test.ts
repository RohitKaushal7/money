import { describe, expect, test } from "bun:test";
import {
	paymentHistory,
	type StoredPayment,
	unstoredEstimates,
} from "./payments";
import { paymentDates } from "./schedule";
import type { RecurringExpense } from "./types";

const RATES = { INR: 1, USD: 85 };

function exp(partial: Partial<RecurringExpense>): RecurringExpense {
	return {
		id: "e1",
		name: "test",
		amount: 6492,
		currency: "INR",
		cadence: "yearly",
		active: true,
		startDate: "2024-12-15",
		...partial,
	};
}

function paid(
	dueDate: string | undefined,
	amount: number,
	extra: Partial<StoredPayment> = {},
): StoredPayment {
	return {
		id: `p-${dueDate ?? extra.date}`,
		dueDate,
		date: dueDate ?? (extra.date as string),
		amount,
		currency: "INR",
		status: "paid",
		...extra,
	};
}

describe("paymentDates", () => {
	test("lists the schedule up to and including today", () => {
		expect(paymentDates(exp({}), "2025-12-15")).toEqual([
			"2024-12-15",
			"2025-12-15",
		]);
		expect(paymentDates(exp({}), "2025-12-14")).toEqual(["2024-12-15"]);
	});

	test("is empty without a start date", () => {
		expect(paymentDates(exp({ startDate: undefined }), "2026-01-01")).toEqual(
			[],
		);
	});
});

describe("paymentHistory", () => {
	test("with nothing written down, every payment is an estimate at today's price", () => {
		const h = paymentHistory(exp({}), [], "2026-12-11", RATES);
		expect(h.entries.map((e) => [e.date, e.amount, e.status])).toEqual([
			["2024-12-15", 6492, "estimated"],
			["2025-12-15", 6492, "estimated"],
		]);
		expect(h.total).toBe(12984);
		expect(h.estimated).toBe(2);
		expect(h.paid).toBe(0);
	});

	test("written-down payments replace the estimates, so the total is what was actually paid", () => {
		const h = paymentHistory(
			exp({}),
			[paid("2024-12-15", 25000), paid("2025-12-15", 15000)],
			"2026-12-15",
			RATES,
		);
		expect(h.entries.map((e) => [e.amount, e.status])).toEqual([
			[25000, "paid"],
			[15000, "paid"],
			[6492, "estimated"],
		]);
		expect(h.total).toBe(46492);
		expect(h.paid).toBe(2);
		expect(h.estimated).toBe(1);
	});

	test("a skipped payment shows but isn't counted", () => {
		const h = paymentHistory(
			exp({ cadence: "monthly", amount: 100, startDate: "2026-01-05" }),
			[{ ...paid("2026-02-05", 0), status: "skipped" }],
			"2026-03-10",
			RATES,
		);
		expect(h.entries.map((e) => e.status)).toEqual([
			"estimated",
			"skipped",
			"estimated",
		]);
		expect(h.total).toBe(200);
		expect(h.skipped).toBe(1);
	});

	test("an extra charge is listed in date order and counted", () => {
		const h = paymentHistory(
			exp({ cadence: "monthly", amount: 20, startDate: "2026-01-05" }),
			[paid(undefined, 60, { date: "2026-01-20", note: "upgrade" })],
			"2026-02-10",
			RATES,
		);
		expect(h.entries.map((e) => [e.date, e.amount, e.dueDate])).toEqual([
			["2026-01-05", 20, "2026-01-05"],
			["2026-01-20", 60, undefined],
			["2026-02-05", 20, "2026-02-05"],
		]);
		expect(h.total).toBe(100);
	});

	test("a corrected first-payment date moves written-down payments with it instead of doubling them", () => {
		const stored = [paid("2024-12-15", 25000), paid("2025-12-15", 15000)];
		const h = paymentHistory(
			exp({ startDate: "2024-12-10" }),
			stored,
			"2026-12-11",
			RATES,
		);
		expect(h.entries.map((e) => [e.dueDate, e.amount, e.status])).toEqual([
			["2024-12-10", 25000, "paid"],
			["2025-12-10", 15000, "paid"],
			["2026-12-10", 6492, "estimated"],
		]);
		expect(h.total).toBe(46492);
	});

	test("a paid payment whose date left the schedule stays as an extra; a stale estimate is dropped", () => {
		const h = paymentHistory(
			exp({ startDate: "2025-09-01" }),
			[
				paid("2024-12-15", 25000),
				{ ...paid("2023-12-15", 30000), status: "estimated" },
			],
			"2025-10-01",
			RATES,
		);
		expect(h.entries.map((e) => [e.date, e.amount, e.status])).toEqual([
			["2024-12-15", 25000, "paid"],
			["2025-09-01", 6492, "estimated"],
		]);
	});

	test("a payment in another currency is converted into the expense's", () => {
		const h = paymentHistory(
			exp({ currency: "USD", amount: 100, cadence: "monthly" }),
			[{ ...paid("2024-12-15", 8500), currency: "INR" }],
			"2025-01-15",
			RATES,
		);
		expect(h.currency).toBe("USD");
		expect(h.converted).toBe(true);
		expect(h.total).toBeCloseTo(200);
	});

	test("unstoredEstimates is what a price change has to freeze", () => {
		const h = paymentHistory(
			exp({}),
			[paid("2024-12-15", 25000)],
			"2026-12-15",
			RATES,
		);
		expect(unstoredEstimates(h).map((e) => e.dueDate)).toEqual([
			"2025-12-15",
			"2026-12-15",
		]);
	});
});
