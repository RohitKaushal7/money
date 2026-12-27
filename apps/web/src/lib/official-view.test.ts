import { describe, expect, test } from "bun:test";
import { readAis, readItr } from "@money/shared";
import {
	ais,
	itr,
	reported,
	taxPaid,
	tds,
} from "@money/shared/testing/tax-files";
import {
	commissionExplains,
	payerTitle,
	previewOf,
	replaces,
} from "./official-view";

const fmt = (n: number) => `₹${n.toLocaleString("en-IN")}`;
const open = <T>(r: { ok: true; file: T } | { ok: false; reason: string }) => {
	if (!r.ok) throw new Error(r.reason);
	return r.file;
};

test("payerTitle reads like a name, not a register entry", () => {
	expect(payerTitle("ALPHA CAPITAL SERVICES PRIVATE LIMITED")).toBe(
		"Alpha Capital Services",
	);
	expect(payerTitle("ABC BANK LTD")).toBe("ABC Bank");
	expect(payerTitle("DELTA TRUST FEB 2026")).toBe("Delta Trust Feb 2026");
	expect(payerTitle("")).toBe("Unnamed payer");
});

describe("previewOf", () => {
	test("an AIS: how far it goes, what it holds, what it leaves out", () => {
		const file = open(
			readAis(
				ais({
					tds: [
						tds("ITO", "x", "ALPHA LIMITED", "ABCD01234E", [
							["30/09/2026", "1,000", "100"],
						]),
						tds("SAL", "x", "EMPLOYER", "EMPL01234E", [
							["30/09/2026", "90,000", "9,000"],
						]),
					],
					sft: [
						reported(
							"PMF",
							"x",
							"R",
							[["5"], ["6"]],
							"Purchase of mutual funds",
						),
					],
					paid: [
						taxPaid([
							["2026-27", "500", "01/09/2026"],
							["2025-26", "700", "01/07/2026"],
						]),
					],
				}),
			),
		);
		expect(previewOf(file, fmt)).toEqual({
			title: "AIS for FY2026-27, up to 30 Sep 2026",
			rows: [
				["Interest", "₹1,000 from 1 payer"],
				["Tax deducted on it", "₹100"],
				["Salary", "₹90,000, with ₹9,000 deducted"],
				["Tax paid directly", "₹500"],
			],
			notes: ["Left out: Purchase of mutual funds (2)"],
		});
	});

	test("an AIS with nothing in it yet, and one with a total that can't be read", () => {
		const empty = open(readAis(ais({})));
		expect(previewOf(empty, fmt)).toEqual({
			title: "AIS for FY2026-27",
			rows: [],
			notes: ["Nothing has been reported yet."],
		});
		expect(
			previewOf(
				{ ...empty, unread: [{ name: "GAMMA LIMITED", amount: 4500 }] },
				fmt,
			).notes,
		).toContain("Couldn't be read, so not counted: Gamma (₹4,500)");
	});

	test("a return: the figures it was filed with", () => {
		expect(previewOf(open(readItr(itr())), fmt)).toEqual({
			title: "Return for FY2025-26",
			rows: [
				["Total income", "₹15,19,000"],
				["Tax", "₹1,10,000"],
				["Deducted before filing", "₹1,01,000"],
				["Paid before filing", "₹2,000"],
				["Left to pay on filing", "₹7,500"],
			],
			notes: [],
		});
		const refund = previewOf(
			open(readItr(itr({ balance: 0, refund: 320 }))),
			fmt,
		);
		expect(refund.rows.at(-1)).toEqual(["Refund", "₹320"]);
	});
});

test("replaces: says what is there already, and when it is the newer one", () => {
	const old = { reportedTo: "2026-06-30", fileDate: "2026-10-05" };
	expect(replaces(undefined, { fileDate: "2026-12-27" })).toBeNull();
	expect(replaces(old, { fileDate: "2026-12-27" })).toEqual({
		text: "Replaces the one from 5 Oct 2026.",
		older: false,
	});
	expect(replaces(old, { fileDate: "2026-09-01" })).toEqual({
		text: "The one you have is newer, from 5 Oct 2026. This would replace it.",
		older: true,
	});
	expect(
		replaces({ reportedTo: null, fileDate: null }, { fileDate: null }),
	).toEqual({ text: "Replaces the one you have.", older: false });
});

test("commission is only mentioned when it about explains the interest gap", () => {
	const gap = [{ kind: "interest" as const, filed: 5700, reported: 5000 }];
	expect(commissionExplains(gap, 690)).toBe(true);
	expect(commissionExplains(gap, 20)).toBe(false);
	expect(
		commissionExplains([{ kind: "interest", filed: 100, reported: 500 }], 400),
	).toBe(false);
	expect(
		commissionExplains([{ kind: "dividends", filed: 700, reported: 0 }], 700),
	).toBe(false);
	expect(commissionExplains([], 0)).toBe(false);
});
