import { describe, expect, test } from "bun:test";
import { readAis, readItr } from "./tax-files";
import { ais, itr, PAN, reported, taxPaid, tds } from "./testing/tax-files";

const read = (o: Parameters<typeof ais>[0]) => {
	const r = readAis(ais(o));
	if (!r.ok) throw new Error(r.reason);
	return r.file;
};
const why = (r: ReturnType<typeof readAis> | ReturnType<typeof readItr>) =>
	r.ok ? "" : r.reason;

describe("readAis", () => {
	test("the year under either Act's name, and who and when", () => {
		expect(read({})).toMatchObject({
			kind: "ais",
			fy: "FY2026-27",
			pan: PAN,
			fileDate: "2026-12-27",
		});
		expect(read({ year: "2025-26", label: "Financial Year" }).fy).toBe(
			"FY2025-26",
		);
	});

	test("tax deducted: one line per active payment, amounts as numbers", () => {
		const file = read({
			tds: [
				tds(
					"ITO",
					"TDS-393(1)[Table: S.No. 5(i)]",
					"ALPHA FINANCE LIMITED",
					"ABCD01234E",
					[
						["30/06/2026", "1,23,456.50", "12,346.00"],
						["31/05/2026", "900.00", "90.00", "Inactive"],
						["30/09/2026", "100.00", "0"],
					],
				),
			],
		});
		expect(file.lines).toEqual([
			{
				source: "tds",
				category: "interest",
				label: null,
				payer: "ALPHA FINANCE LIMITED",
				payerId: "ABCD01234E",
				amount: 123456.5,
				tds: 12346,
				date: "2026-06-30",
				forFy: null,
			},
			expect.objectContaining({ amount: 100, tds: 0, date: "2026-09-30" }),
		]);
		expect(file.reportedTo).toBe("2026-09-30");
	});

	test("missing amounts and dates are nothing, not NaN", () => {
		const { lines } = read({
			tds: [tds("IND", "x", "A BANK", "ABCD01234E", [["-", "-", null]])],
		});
		expect(lines[0]).toMatchObject({ amount: 0, tds: 0, date: null });
	});

	test("the kind comes from the category code, whatever the section is called", () => {
		const kinds = (codes: string[]) =>
			read({
				tds: codes.map((c) =>
					tds(
						c,
						"TDS-1",
						`P ${c}`,
						"ABCD01234E",
						[["01/04/2026", "1", "0"]],
						`Name of ${c}`,
					),
				),
			}).lines.map((l) => [l.category, l.label]);
		expect(
			kinds(["SAL", "IND", "ITO", "SCT", "IDB", "BRC", "DIV", "ZZZ"]),
		).toEqual([
			["salary", null],
			["deposit", null],
			["interest", null],
			["trust", null],
			["business_trust", null],
			["commission", null],
			["dividend", null],
			["other", "Name of ZZZ"],
		]);
	});

	test("tax collected on a purchase is tax taken, not income", () => {
		const { lines } = read({
			tds: [
				tds(
					"XYZ",
					"TCS-206C(1G)",
					"A TRAVEL CO",
					"ABCD01234E",
					[["01/05/2026", "50,000", "2,500"]],
					"Remittance",
				),
			],
		});
		expect(lines).toEqual([
			expect.objectContaining({
				source: "tcs",
				category: "tcs",
				label: "Remittance",
				amount: 0,
				tds: 2500,
			}),
		]);
	});

	test("reported interest and dividends are kept without the payer's id; purchases are skipped and counted", () => {
		const file = read({
			sft: [
				reported("IND", "SFT-016(TD)", "A BANK", [
					["10,000"],
					["2,000"],
					["500", "Inactive"],
				]),
				reported("DIV", "SFT-015", "B MILLS LIMITED", [["80"]]),
				reported(
					"PMF",
					"SFT-18(Pur)",
					"C REGISTRAR",
					[["1,000"], ["2,000"]],
					"Purchase of mutual funds",
				),
				reported(
					"PMF",
					"SFT-17(Pur)",
					"D REGISTRAR",
					[["1"]],
					"Purchase of mutual funds",
				),
			],
		});
		expect(
			file.lines.map((l) => [
				l.source,
				l.category,
				l.payer,
				l.payerId,
				l.amount,
				l.tds,
				l.date,
			]),
		).toEqual([
			["reported", "deposit", "A BANK", null, 10000, 0, null],
			["reported", "deposit", "A BANK", null, 2000, 0, null],
			["reported", "dividend", "B MILLS LIMITED", null, 80, 0, null],
		]);
		expect(file.skipped).toEqual([
			{ name: "Purchase of mutual funds", count: 3 },
		]);
		expect(file.reportedTo).toBeNull();
	});

	test("a payer's name may hold brackets of its own", () => {
		const { lines } = read({
			tds: [
				tds("ITO", "x", "BETA (INDIA) LIMITED", "ABCD01234E", [
					["01/04/2026", "1", "0"],
				]),
			],
		});
		expect(lines[0]?.payer).toBe("BETA (INDIA) LIMITED");
	});

	test("a total without its rows is listed, not counted; empty places are fine", () => {
		const bare = tds("ITO", "x", "GAMMA LIMITED", "ABCD01234E", []);
		const summary = bare.l2.columnData[0] as (string | null)[];
		summary[5] = "4,500.00";
		const file = read({
			tds: [
				{ title: bare.title, infoSrcId: "x", l2: bare.l2 },
				{},
				{ title: "" },
			],
		});
		expect(file.lines).toEqual([]);
		expect(file.unread).toEqual([{ name: "GAMMA LIMITED", amount: 4500 }]);
	});

	test("rows whose standing it can't tell are listed, not dropped quietly", () => {
		const file = read({
			tds: [
				tds("ITO", "x", "GAMMA LIMITED", "ABCD01234E", [
					["01/04/2026", "700", "70", "Revised"],
					["01/05/2026", "50", "5"],
				]),
			],
		});
		expect(file.lines.map((l) => l.amount)).toEqual([50]);
		expect(file.unread).toEqual([{ name: "GAMMA LIMITED", amount: 700 }]);
	});

	test("a payer known by a PAN, as a person can be, loses it", () => {
		const { lines } = read({
			tds: [
				tds("ITO", "x", "SOMEONE", "ABCPK1234L", [["01/04/2026", "1", "0"]]),
			],
		});
		expect(lines[0]).toMatchObject({ payer: "SOMEONE", payerId: null });
	});

	test("tax paid belongs to the year it was paid for", () => {
		const { lines } = read({
			paid: [
				taxPaid([
					["2025-26", "39,410", "17/07/2026"],
					["2026-27", "5,000", "14/12/2026"],
				]),
			],
		});
		expect(lines).toEqual([
			{
				source: "paid",
				category: null,
				label: "Advance Tax",
				payer: "",
				payerId: null,
				amount: 39410,
				tds: 0,
				date: "2026-07-17",
				forFy: "FY2025-26",
			},
			expect.objectContaining({ amount: 5000, forFy: "FY2026-27" }),
		]);
	});

	test("refuses what it doesn't know, in words", () => {
		expect(why(readAis(ais({ year: "2024-25" })))).toBe(
			"That file is for FY2024-25. The app goes back to FY2025-26.",
		);
		for (const junk of [{}, [], null, "x", { partB: {} }, itr()])
			expect(why(readAis(junk))).toBe(
				"This isn't an AIS file the app can read.",
			);
		expect(why(readAis(ais({ pan: "nope" })))).toBe(
			"This isn't an AIS file the app can read.",
		);
	});
});

describe("readItr", () => {
	const file = (o?: Parameters<typeof itr>[0]) => {
		const r = readItr(itr(o));
		if (!r.ok) throw new Error(r.reason);
		return r.file;
	};

	test("final figures, and the TDS claimed from each payer", () => {
		expect(file()).toEqual({
			kind: "itr",
			fy: "FY2025-26",
			pan: PAN,
			fileDate: "2026-07-19",
			figures: {
				totalIncome: 1519000,
				salary: 1500000,
				interest: 90000,
				dividends: 4000,
				tax: 110000,
				interestCharged: 500,
				tds: 101000,
				taxPaid: 2000,
				balance: 7500,
				regime: "new",
			},
			lines: [
				{
					source: "claimed",
					category: "salary",
					label: null,
					payer: "TEST EMPLOYER",
					payerId: "EMPL01234A",
					amount: 1500000,
					tds: 100000,
					date: null,
					forFy: null,
				},
				{
					source: "claimed",
					category: null,
					label: null,
					payer: "",
					payerId: "ABCD01234E",
					amount: 10000,
					tds: 1000,
					date: null,
					forFy: null,
				},
			],
		});
	});

	test("a refund is a negative balance", () => {
		expect(file({ balance: 0, refund: 320 }).figures.balance).toBe(-320);
	});

	test("schedules that aren't there are nothing", () => {
		const j = itr() as { ITR: { ITR2: Record<string, unknown> } };
		for (const k of ["ScheduleTDS1", "ScheduleTDS2", "ScheduleOS", "ScheduleS"])
			delete j.ITR.ITR2[k];
		const r = readItr(j);
		expect(r.ok && r.file.lines).toEqual([]);
		expect(r.ok && r.file.figures).toMatchObject({
			salary: 0,
			interest: 0,
			tax: 110000,
		});
	});

	test("nothing personal comes along", () => {
		expect(JSON.stringify(file())).not.toMatch(
			/Test Road|9000000000|123456789|1980/,
		);
	});

	test("refuses other forms and other files, in words", () => {
		expect(why(readItr({ ITR: { ITR1: {} } }))).toBe(
			"Only ITR-2 returns can be read so far. This is ITR-1.",
		);
		expect(why(readItr(itr({ year: "2025" })))).toBe(
			"That file is for FY2024-25. The app goes back to FY2025-26.",
		);
		const broken = itr() as { ITR: { ITR2: Record<string, unknown> } };
		delete broken.ITR.ITR2.PartB_TTI;
		for (const junk of [{}, [], null, { ITR: {} }, ais({}), broken])
			expect(why(readItr(junk))).toBe(
				"This isn't an ITR file the app can read.",
			);
	});
});
