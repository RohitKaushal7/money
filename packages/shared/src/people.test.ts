import { describe, expect, test } from "bun:test";
import {
	isCounted,
	maskPan,
	normalizePan,
	type Person,
	type PersonRelation,
	taxedAs,
} from "./people";
import type { Investment } from "./types";

describe("PAN", () => {
	test("is accepted in any case and with spaces", () => {
		expect(normalizePan("ABCPK1234L")).toBe("ABCPK1234L");
		expect(normalizePan(" abc pk1234l ")).toBe("ABCPK1234L");
	});

	test("anything not shaped like one is refused", () => {
		for (const bad of ["", "ABC", "ABCPK12345", "1BCPK1234L", "ABCPK1234LL"]) {
			expect(normalizePan(bad)).toBeNull();
		}
	});

	test("is masked the way the tax department masks it", () => {
		expect(maskPan("ABCPK1234L")).toBe("XXXPK1234L");
	});
});

const person = (id: string, relation: PersonRelation): Person => ({
	id,
	name: `P${id}`,
	relation,
});
const held = (over: Partial<Investment>): Investment => ({
	id: "h",
	name: "FD",
	type: "fd",
	incomeClass: "income",
	valuationSource: "manual",
	isPassiveIncomeSource: true,
	active: true,
	...over,
});

describe("whose tax a holding falls under", () => {
	test("a holding in the owner's own name is the owner's", () => {
		expect(taxedAs(held({}), [])).toBeNull();
	});

	test("most people are taxed on what is in their name", () => {
		for (const r of [
			"parent",
			"grandparent",
			"sibling",
			"adult_child",
			"other",
		] as const) {
			expect(taxedAs(held({ ownerId: "7" }), [person("7", r)])).toBe("7");
		}
	});

	test("money given to a spouse or son's wife stays the giver's, their own is theirs", () => {
		for (const r of ["spouse", "sons_wife"] as const) {
			const people = [person("7", r)];
			expect(taxedAs(held({ ownerId: "7" }), people)).toBeNull();
			expect(taxedAs(held({ ownerId: "7", countsInPlan: false }), people)).toBe(
				"7",
			);
		}
	});

	test("a minor child's income is always the parent's", () => {
		const people = [person("7", "minor_child")];
		for (const countsInPlan of [true, false]) {
			expect(taxedAs(held({ ownerId: "7", countsInPlan }), people)).toBeNull();
		}
	});

	test("an owner who no longer exists is never mistaken for the app's owner", () => {
		expect(taxedAs(held({ ownerId: "99" }), [])).toBe("99");
	});
});

test("a holding counts unless it is switched off", () => {
	expect(isCounted(held({}))).toBe(true);
	expect(isCounted(held({ countsInPlan: true }))).toBe(true);
	expect(isCounted(held({ countsInPlan: false }))).toBe(false);
});
