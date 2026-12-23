import { describe, expect, test } from "bun:test";
import { type HoldingSort, sortRollups } from "./holding-sort";

const member = (
	name: string,
	currentValue: number,
	monthly: number,
	annualRate?: number,
	maturityDate?: string,
) => ({ name, currentValue, monthly, annualRate, maturityDate });

const single = (m: ReturnType<typeof member>) => ({
	name: m.name,
	value: m.currentValue,
	monthly: m.monthly,
	rate: m.annualRate ?? null,
	members: [m],
});

const funds = single(member("Mutual Funds", 1000, 5, 0.07));
const deposit = single(member("deposit", 300, 2, 0.08, "2027-06-01"));
const bonds = {
	name: "Bonds",
	value: 900,
	monthly: 9,
	rate: 0.12,
	members: [
		member("Zeta", 200, 2, 0.12, "2028-01-01"),
		member("Alpha", 400, 4, 0.11, "15/01/2027"),
		member("Mid", 300, 3, 0.12),
	],
};
const rollups = [deposit, bonds, funds];

const names = (sort: HoldingSort) =>
	sortRollups(rollups, sort).map((r) => r.name);
const inBonds = (sort: HoldingSort) =>
	sortRollups(rollups, sort)
		.find((r) => r.name === "Bonds")
		?.members.map((m) => m.name);

describe("sortRollups", () => {
	test("value: largest first, inside a group too", () => {
		expect(names("value")).toEqual(["Mutual Funds", "Bonds", "deposit"]);
		expect(inBonds("value")).toEqual(["Alpha", "Mid", "Zeta"]);
	});

	test("monthly: what earns the most first", () => {
		expect(names("monthly")).toEqual(["Bonds", "Mutual Funds", "deposit"]);
		expect(inBonds("monthly")).toEqual(["Alpha", "Mid", "Zeta"]);
	});

	test("rate: highest first, equal rates by value", () => {
		expect(names("rate")).toEqual(["Bonds", "deposit", "Mutual Funds"]);
		expect(inBonds("rate")).toEqual(["Mid", "Zeta", "Alpha"]);
	});

	test("rate: a holding with no rate goes last, below a 0% one", () => {
		const none = single(member("None", 9000, 0));
		const zero = single(member("Zero", 1, 0, 0));
		expect(sortRollups([none, zero], "rate").map((r) => r.name)).toEqual([
			"Zero",
			"None",
		]);
	});

	test("maturity: soonest first whatever the date format, undated last; a group counts as its soonest member", () => {
		expect(names("maturity")).toEqual(["Bonds", "deposit", "Mutual Funds"]);
		expect(inBonds("maturity")).toEqual(["Alpha", "Zeta", "Mid"]);
	});

	test("name: A–Z ignoring case", () => {
		expect(names("name")).toEqual(["Bonds", "deposit", "Mutual Funds"]);
		expect(inBonds("name")).toEqual(["Alpha", "Mid", "Zeta"]);
	});

	test("leaves the input alone", () => {
		sortRollups(rollups, "name");
		expect(rollups.map((r) => r.name)).toEqual([
			"deposit",
			"Bonds",
			"Mutual Funds",
		]);
		expect(bonds.members[0]?.name).toBe("Zeta");
	});
});
