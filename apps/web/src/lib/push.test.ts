import { describe, expect, test } from "bun:test";
import { deviceLabel, urlBase64ToUint8Array } from "./push";

describe("urlBase64ToUint8Array", () => {
	test("decodes a url-safe base64 string without padding", () => {
		// "hello?>" -> aGVsbG8_Pg (url-safe: '_' for '/', no '=' padding)
		expect([...urlBase64ToUint8Array("aGVsbG8_Pg")]).toEqual([
			104, 101, 108, 108, 111, 63, 62,
		]);
	});
	test("maps - and _ to + and /", () => {
		expect([...urlBase64ToUint8Array("-_8")]).toEqual([251, 255]);
	});
});

describe("deviceLabel", () => {
	test("iPhone", () => {
		expect(
			deviceLabel(
				"Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Safari/604.1",
			),
		).toBe("iPhone");
	});
	test("Android", () => {
		expect(
			deviceLabel(
				"Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/120 Mobile Safari/537.36",
			),
		).toBe("Android");
	});
	test("Mac", () => {
		expect(
			deviceLabel(
				"Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Safari/605.1.15",
			),
		).toBe("Mac");
	});
	test("Windows, Linux, fallback", () => {
		expect(deviceLabel("Mozilla/5.0 (Windows NT 10.0; Win64; x64)")).toBe(
			"Windows",
		);
		expect(deviceLabel("Mozilla/5.0 (X11; Linux x86_64)")).toBe("Linux");
		expect(deviceLabel("curl/8")).toBe("Browser");
	});
});
