import { describe, expect, test } from "bun:test";
import { filterRollups, ownersIn } from "./holding-owner";

const m = (id: string, value: number, rate: number, ownerId?: string) => ({
	id,
	ownerId,
	currentValue: value,
	annualRate: rate,
	monthly: (value * rate) / 12,
});
const group = {
	group: "FDs",
	name: "FDs",
	value: 400_000,
	rate: 0.075,
	monthly: 2_500,
	members: [m("1", 100_000, 0.06), m("2", 300_000, 0.08, "a")],
};
const single = {
	group: null,
	name: "Bond",
	value: 50_000,
	rate: 0.12,
	monthly: 500,
	members: [m("3", 50_000, 0.12)],
};

describe("filtering the plan by whose name holdings are in", () => {
	test("everyone is the list as it came", () => {
		expect(filterRollups([group, single], "all")).toEqual([group, single]);
	});

	test("a mixed group keeps one person's share, with its own totals", () => {
		const [mine, bond] = filterRollups([group, single], "me");
		expect(mine?.members.map((x) => x.id)).toEqual(["1"]);
		expect(mine?.value).toBe(100_000);
		expect(mine?.monthly).toBeCloseTo(500, 6);
		expect(mine?.rate).toBeCloseTo(0.06, 9);
		expect(bond).toEqual(single);
	});

	test("groups with nothing of theirs are left out", () => {
		const theirs = filterRollups([group, single], "a");
		expect(theirs.map((r) => r.name)).toEqual(["FDs"]);
		expect(theirs[0]?.value).toBe(300_000);
	});

	test("a group's rate is weighted by value", () => {
		const three = {
			...group,
			members: [...group.members, m("4", 100_000, 0.1)],
		};
		expect(filterRollups([three], "me")[0]?.rate).toBeCloseTo(0.08, 9);
	});

	test("the people to choose from are the ones in the list", () => {
		expect(ownersIn([group, single])).toEqual(["a"]);
		expect(ownersIn([single])).toEqual([]);
	});
});
