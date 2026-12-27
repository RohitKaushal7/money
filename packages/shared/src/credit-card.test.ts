import { describe, expect, test } from "bun:test";
import { cleanWords, isPartialDate, normalizePhrase } from "./credit-card";

describe("cleanWords", () => {
	test("trims, lower-cases, drops repeats and words with nothing to search", () => {
		expect(cleanWords([" Swiggy", "swiggy", "!!", "Instamart "])).toEqual([
			"swiggy",
			"instamart",
		]);
	});

	test("two spellings that search the same are one word", () => {
		expect(cleanWords(["big-basket", "big basket"])).toEqual(["big-basket"]);
	});
});

test("normalizePhrase keeps letters and digits of any script", () => {
	expect(normalizePhrase("  Book-My  Show! 24x7 ")).toBe("book my show 24x7");
	expect(normalizePhrase("किराना")).toBe("किराना");
});

test("isPartialDate takes a year, a month or a real day", () => {
	for (const ok of ["2022", "2022-03", "2024-02-29"])
		expect(isPartialDate(ok)).toBe(true);
	for (const bad of ["2023-02-29", "2022-13", "2022-00", "22", "", "2022-3"])
		expect(isPartialDate(bad)).toBe(false);
});
