import { describe, expect, test } from "bun:test";
import {
	EVERYTHING,
	isHidden,
	type Layout,
	normalize,
	PRESETS,
	presetOf,
	resolve,
	tabCount,
} from "./layout";

const custom = (over: Partial<Layout>): Layout => ({ ...EVERYTHING, ...over });

describe("normalize", () => {
	test("investments off takes the Wealth tab with it", () => {
		const l = normalize(custom({ investments: false }));
		expect(l.tabs.wealth).toBe(false);
	});

	test("never leaves no tabs: Plan stays", () => {
		const l = normalize(
			custom({
				tabs: { home: false, spending: false, plan: false, wealth: false },
			}),
		);
		expect(l.tabs.plan).toBe(true);
		expect(l.start).toBe("/plan");
	});

	test("a start screen that isn't showing moves to the first tab that is", () => {
		const l = normalize(
			custom({
				tabs: { home: false, spending: true, plan: true, wealth: true },
				start: "/",
			}),
		);
		expect(l.start).toBe("/spending");
	});
});

describe("resolve and presetOf", () => {
	test("an unknown id falls back to everything", () => {
		// @ts-expect-error — a stale id from an older build
		expect(resolve("gone", EVERYTHING)).toEqual(EVERYTHING);
	});

	test("custom resolves to what was built, normalised", () => {
		expect(resolve("custom", custom({ investments: false })).tabs.wealth).toBe(
			false,
		);
	});

	test("a hand-built layout identical to a preset is recognised as it", () => {
		expect(presetOf(PRESETS.spends.layout)).toBe("spends");
		expect(
			presetOf(
				custom({
					tabs: { home: false, spending: false, plan: true, wealth: true },
					investments: false,
					start: "/plan",
				}),
			),
		).toBe("spends");
		expect(
			presetOf(custom({ tabs: { ...EVERYTHING.tabs, home: false } })),
		).toBe(null);
	});
});

describe("isHidden", () => {
	const spends = resolve("spends", EVERYTHING);

	test("hidden tabs and their sub-paths", () => {
		expect(isHidden("/", spends)).toBe(true);
		expect(isHidden("/spending", spends)).toBe(true);
		expect(isHidden("/plan", spends)).toBe(false);
	});

	test("investments off hides every page about what you own", () => {
		const priv = resolve("private", EVERYTHING);
		expect(isHidden("/wealth", priv)).toBe(true);
		expect(isHidden("/reconcile", priv)).toBe(true);
		expect(isHidden("/tax", priv)).toBe(true);
		expect(isHidden("/transactions", priv)).toBe(false);
	});

	test("More and Settings are always reachable", () => {
		expect(isHidden("/more", spends)).toBe(false);
		expect(isHidden("/settings", spends)).toBe(false);
	});

	test("everything hides nothing", () => {
		for (const p of ["/", "/plan", "/wealth", "/tax", "/reconcile"])
			expect(isHidden(p, EVERYTHING)).toBe(false);
	});
});

test("tabCount", () => {
	expect(tabCount(resolve("spends", EVERYTHING))).toBe(1);
	expect(tabCount(EVERYTHING)).toBe(4);
});
