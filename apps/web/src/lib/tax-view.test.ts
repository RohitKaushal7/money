import { describe, expect, test } from "bun:test";
import type { ForecastHolding, ForecastPerson } from "@money/shared";
import { roomState, taxedAsOwner, taxGroups } from "./tax-view";

const h = (id: string, o: Partial<ForecastHolding> = {}): ForecastHolding => ({
	id,
	name: id,
	type: "fd",
	group: null,
	value: 0,
	status: "live",
	countsInPlan: true,
	taxFree: false,
	clubbed: false,
	yearlyIncome: 100,
	tax: 31,
	...o,
});
const person = (
	id: string | null,
	holdings: ForecastHolding[],
	taxable = 0,
	tax = 0,
	noTds = 400_000,
): ForecastPerson => ({
	id,
	name: id,
	taxable,
	taxFree: 0,
	tax,
	rate: 0,
	room: {
		noTds: { limit: noTds, left: Math.max(0, noTds - taxable) },
		noTax: { limit: 1_200_000, left: Math.max(0, 1_200_000 - taxable) },
		returnAbove: 400_000,
	},
	holdings,
});

describe("the owner's tax, row by row", () => {
	test("groups add up, and the dearest comes first", () => {
		const groups = taxGroups([
			h("a", { group: "FDs", yearlyIncome: 100, tax: 30 }),
			h("b", { tax: 50, yearlyIncome: 160 }),
			h("c", { group: "FDs", yearlyIncome: 200, tax: 60 }),
		]);
		expect(groups.map((g) => [g.name, g.income, g.tax])).toEqual([
			["FDs", 300, 90],
			["b", 160, 50],
		]);
		expect(groups[0]?.holdings.map((x) => x.id)).toEqual(["c", "a"]);
	});

	test("leaves out what is tax-free or has no forecast", () => {
		expect(
			taxGroups([
				h("free", { taxFree: true, tax: 0 }),
				h("fund", { yearlyIncome: null, tax: null }),
			]),
		).toEqual([]);
	});

	test("includes what is in a spouse's name but taxed as the owner's", () => {
		const rows = taxedAsOwner([
			person(null, [h("mine")]),
			person("s", [h("given", { clubbed: true }), h("own")]),
			person("a", [h("theirs")]),
		]);
		expect(rows.map((r) => r.id)).toEqual(["mine", "given"]);
	});
});

describe("how much room a person has", () => {
	test("under the first limit nothing is due and TDS can be stopped", () => {
		expect(roomState(person("a", [], 203_000))).toEqual({
			stage: "clear",
			limit: 400_000,
			left: 197_000,
			filled: 203_000 / 400_000,
			mustFile: false,
		});
	});

	test("between the limits tax is nil but a return is needed", () => {
		expect(roomState(person("a", [], 700_000))).toMatchObject({
			stage: "refund",
			limit: 1_200_000,
			left: 500_000,
			mustFile: true,
		});
	});

	test("past the second, tax is due", () => {
		expect(roomState(person("a", [], 1_500_000, 109_200))).toMatchObject({
			stage: "taxed",
			left: 0,
			filled: 1,
			mustFile: true,
		});
	});

	test("from 60 the first limit reaches the second, but the return is still needed", () => {
		expect(roomState(person("a", [], 700_000, 0, 1_200_000))).toMatchObject({
			stage: "clear",
			left: 500_000,
			mustFile: true,
		});
	});
});
