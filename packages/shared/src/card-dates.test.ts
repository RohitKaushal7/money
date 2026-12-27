import { describe, expect, test } from "bun:test";
import { cardDates, nextAnniversary } from "./card-dates";

describe("cardDates", () => {
	// billDay, dueDay, today → cycleStart, nextBill, nextDue, payBy
	const rows: [
		number | undefined,
		number | undefined,
		string,
		string | undefined,
		string | undefined,
		string | undefined,
		string | undefined,
	][] = [
		[
			12,
			1,
			"2026-12-27",
			"2026-12-13",
			"2027-01-12",
			"2027-01-01",
			"2027-02-01",
		],
		// a short month: the 31st bills on the last day, then goes back to the 31st
		[
			31,
			20,
			"2027-02-10",
			"2027-02-01",
			"2027-02-28",
			"2027-02-20",
			"2027-03-20",
		],
		[
			31,
			20,
			"2027-03-01",
			"2027-03-01",
			"2027-03-31",
			"2027-03-20",
			"2027-04-20",
		],
		// bill day itself: today still goes on today's bill
		[
			27,
			15,
			"2026-12-27",
			"2026-11-28",
			"2026-12-27",
			"2027-01-15",
			"2027-01-15",
		],
		// due on the bill day: that is the month after's bill day, never the same one
		[
			5,
			5,
			"2026-12-05",
			"2026-11-06",
			"2026-12-05",
			"2026-12-05",
			"2027-01-05",
		],
		[
			5,
			25,
			"2026-12-03",
			"2026-11-06",
			"2026-12-05",
			"2026-12-25",
			"2026-12-25",
		],
		[
			30,
			18,
			"2028-03-01",
			"2028-03-01",
			"2028-03-30",
			"2028-03-18",
			"2028-04-18",
		],
		[
			12,
			undefined,
			"2026-12-27",
			"2026-12-13",
			"2027-01-12",
			undefined,
			undefined,
		],
		[undefined, 1, "2026-12-27", undefined, undefined, "2027-01-01", undefined],
		[
			undefined,
			undefined,
			"2026-12-27",
			undefined,
			undefined,
			undefined,
			undefined,
		],
	];
	for (const [
		billDay,
		dueDay,
		today,
		cycleStart,
		nextBill,
		nextDue,
		payBy,
	] of rows)
		test(`bill ${billDay ?? "–"}, due ${dueDay ?? "–"} on ${today}`, () => {
			expect(cardDates({ billDay, dueDay }, today)).toEqual({
				cycleStart,
				nextBill,
				nextDue,
				payBy,
			});
		});
});

describe("nextAnniversary", () => {
	const rows: [string | undefined, string, string | null][] = [
		["2023-11-14", "2026-12-27", "2027-11-14"],
		["2023-11-14", "2026-11-14", "2026-11-14"],
		["2024-02", "2026-12-27", "2027-02-01"],
		["2024-02-29", "2026-12-27", "2027-02-28"],
		// the day it was opened is not an anniversary
		["2026-12", "2026-12-01", "2027-12-01"],
		["2026-12", "2026-12-27", "2027-12-01"],
		["2022", "2026-12-27", null],
		[undefined, "2026-12-27", null],
	];
	for (const [opened, today, want] of rows)
		test(`opened ${opened ?? "–"}, on ${today}`, () => {
			expect(nextAnniversary(opened, today)).toBe(want);
		});
});
