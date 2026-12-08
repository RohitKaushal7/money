import { describe, expect, test } from "bun:test";
import { ITEM_COLORS, itemColor, monogram } from "./item-colors";

describe("itemColor", () => {
	test("a picked colour wins", () => {
		expect(itemColor("Netflix", "teal")).toBe("teal");
	});

	test("an unknown or absent pick falls back to one dealt from the name", () => {
		const dealt = itemColor("Netflix");
		expect(ITEM_COLORS).toContain(dealt);
		expect(itemColor("Netflix", "fuchsia")).toBe(dealt);
		expect(itemColor("Netflix", null)).toBe(dealt);
	});

	test("is stable across case and spacing", () => {
		expect(itemColor("  netflix ")).toBe(itemColor("Netflix"));
		expect(itemColor("Bengaluru  Flat")).toBe(itemColor("bengaluru flat"));
	});

	test("never deals the neutral", () => {
		for (let i = 0; i < 200; i++)
			expect(itemColor(`item ${i}`)).not.toBe("stone");
	});

	test("spreads names across the palette", () => {
		const seen = new Set(
			Array.from({ length: 60 }, (_, i) => itemColor(`sub ${i}`)),
		);
		expect(seen.size).toBeGreaterThanOrEqual(6);
	});
});

describe("monogram", () => {
	test("first letters of the first two words", () => {
		expect(monogram("Bengaluru Flat")).toBe("BF");
		expect(monogram("House Rent - BLR")).toBe("HR");
	});

	test("one word is one letter", () => {
		expect(monogram("Netflix")).toBe("N");
		expect(monogram("traya.health")).toBe("TH");
	});

	test("skips symbols, keeps digits, and never comes back empty", () => {
		expect(monogram("🎬 Netflix")).toBe("N");
		expect(monogram("1Password")).toBe("1");
		expect(monogram("—")).toBe("·");
	});
});
