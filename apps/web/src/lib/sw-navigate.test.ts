import { describe, expect, test } from "bun:test";
import { navigateTarget } from "./sw-navigate";

describe("navigateTarget", () => {
	test("accepts a relative path with query", () => {
		expect(navigateTarget({ type: "navigate", url: "/plan?holding=h1" })).toBe(
			"/plan?holding=h1",
		);
	});
	test("rejects other message types and shapes", () => {
		expect(navigateTarget({ type: "other", url: "/plan" })).toBeNull();
		expect(navigateTarget(null)).toBeNull();
		expect(navigateTarget("navigate")).toBeNull();
		expect(navigateTarget({ type: "navigate", url: 5 })).toBeNull();
	});
	test("rejects cross-origin and protocol-relative urls", () => {
		expect(
			navigateTarget({ type: "navigate", url: "https://evil.example/" }),
		).toBeNull();
		expect(
			navigateTarget({ type: "navigate", url: "//evil.example/" }),
		).toBeNull();
		expect(
			navigateTarget({ type: "navigate", url: "/\\evil.example/" }),
		).toBeNull();
		expect(navigateTarget({ type: "navigate", url: "plan" })).toBeNull();
	});
});
