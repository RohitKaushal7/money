import { describe, expect, test } from "bun:test";
import { maskPan, normalizePan } from "./people";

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
