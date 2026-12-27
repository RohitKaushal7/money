import { describe, expect, test } from "bun:test";
import { ais, itr } from "@money/shared/testing/tax-files";
import { needsPassword, openTaxFile } from "./open-tax-file";

const PASSWORD = "abcpk1234l01011980";
const hex = (b: Uint8Array) =>
	[...b].map((x) => x.toString(16).padStart(2, "0")).join("");

/** Lock a file the way the tax department does. */
async function lock(json: unknown, secret = "abcpk1234lGQ39%*g01011980") {
	const iv = crypto.getRandomValues(new Uint8Array(16));
	const salt = crypto.getRandomValues(new Uint8Array(16));
	const base = await crypto.subtle.importKey(
		"raw",
		new TextEncoder().encode(secret),
		"PBKDF2",
		false,
		["deriveKey"],
	);
	const key = await crypto.subtle.deriveKey(
		{ name: "PBKDF2", hash: "SHA-256", salt, iterations: 1000 },
		base,
		{ name: "AES-CBC", length: 256 },
		false,
		["encrypt"],
	);
	const data = await crypto.subtle.encrypt(
		{ name: "AES-CBC", iv },
		key,
		new TextEncoder().encode(JSON.stringify(json)),
	);
	return hex(iv) + hex(salt) + new Uint8Array(data).toBase64();
}
const reason = async (text: string, password = "") => {
	const r = await openTaxFile(text, password);
	return r.ok ? "opened" : r.reason;
};
const WRONG =
	"That password doesn't open this file. It's the PAN in small letters, then the date of birth as DDMMYYYY.";

describe("an AIS", () => {
	test("opens with the portal's password, however it is typed", async () => {
		const text = `${await lock(ais({ year: "2026-27" }))}\n`;
		expect(needsPassword(text)).toBe(true);
		for (const typed of [
			PASSWORD,
			" ABCPK1234L 01011980 ",
			"abcpk1234l01/01/1980",
		]) {
			const r = await openTaxFile(text, typed);
			expect(r.ok && r.file).toMatchObject({ kind: "ais", fy: "FY2026-27" });
		}
	});

	test("a wrong password, or one of another shape, says what it should be", async () => {
		const text = await lock(ais({}));
		for (const typed of ["abcpk1234l02011980", "", "01011980", "hunter2"])
			expect(await reason(text, typed)).toBe(WRONG);
	});

	test("one that opens to something else is refused by the reader", async () => {
		expect(await reason(await lock({ hello: 1 }), PASSWORD)).toBe(
			"This isn't an AIS file the app can read.",
		);
	});

	test("without a secure connection it says so", async () => {
		const text = await lock(ais({}));
		const real = Object.getOwnPropertyDescriptor(globalThis, "crypto");
		Object.defineProperty(globalThis, "crypto", {
			value: {},
			configurable: true,
		});
		try {
			expect(await reason(text, PASSWORD)).toBe(
				"Opening an AIS needs a secure (https) connection.",
			);
		} finally {
			Object.defineProperty(globalThis, "crypto", real as PropertyDescriptor);
		}
	});
});

test("a return is plain, and needs no password", async () => {
	const text = JSON.stringify(itr());
	expect(needsPassword(text)).toBe(false);
	const r = await openTaxFile(`\uFEFF${text}`, "");
	expect(r.ok && r.file.kind).toBe("itr");
});

test("an AIS already unlocked opens too", async () => {
	const r = await openTaxFile(JSON.stringify(ais({})), "");
	expect(r.ok && r.file.kind).toBe("ais");
});

test("other files are refused in words", async () => {
	expect(await reason("%PDF-1.7 …")).toBe(
		"That's the PDF. Download the JSON instead.",
	);
	for (const junk of ["", "a,b,c\n1,2,3", "{not json", "[1,2]", "null", "{}"])
		expect(await reason(junk)).toBe("This isn't an AIS or ITR file.");
	expect(await reason('{"ITR":{"ITR1":{}}}')).toBe(
		"Only ITR-2 returns can be read so far. This is ITR-1.",
	);
});
