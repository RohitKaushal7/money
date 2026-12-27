import { describe, expect, test } from "bun:test";
import type { Person } from "./people";
import { computeRegime, ZERO_CG, ZERO_DEDUCTIONS } from "./tax";
import type { ItrFigures, TaxLine } from "./tax-files";
import {
	aboutRupees,
	aisReach,
	clubbedIncome,
	compareReturn,
	leftOnFiling,
	officialFigures,
	type PaidNote,
	type PayerLink,
	stillToCover,
} from "./tax-official";
import type { Investment } from "./types";

const line = (o: Partial<TaxLine>): TaxLine => ({
	source: "tds",
	category: "interest",
	label: null,
	payer: "ALPHA FINANCE LIMITED",
	payerId: "ABCD01234E",
	amount: 0,
	tds: 0,
	date: "2026-09-30",
	forFy: null,
	...o,
});
/** ₹1,000 a month unless told otherwise */
const holding = (o: Partial<Investment> = {}): Investment => ({
	id: "1",
	name: "Alpha",
	type: "bond",
	incomeClass: "income",
	valuationSource: "manual",
	isPassiveIncomeSource: true,
	active: true,
	principal: 100000,
	currentValue: 100000,
	annualRate: 0.12,
	...o,
});
const link = (o: Partial<PayerLink> = {}): PayerLink => ({
	id: "9",
	payer: "OMEGA LIMITED",
	names: ["OMEGA"],
	tans: ["OMEG01234E"],
	holdingIds: [],
	ignored: null,
	none: false,
	...o,
});
const omega = (o: Partial<TaxLine> = {}) =>
	line({
		payer: "OMEGA LIMITED",
		payerId: "OMEG01234E",
		amount: 600,
		tds: 60,
		...o,
	});

const figures = (o: Partial<Parameters<typeof officialFigures>[0]> = {}) =>
	officialFigures({
		fy: "FY2026-27",
		personId: null,
		today: "2026-12-27",
		ais: {
			lines: [line({ amount: 6000, tds: 600 })],
			reportedTo: "2026-09-30",
			fileDate: "2026-12-27",
		},
		hasReturn: false,
		links: [],
		investments: [holding()],
		fine: [],
		...o,
	});
const withLines = (lines: TaxLine[], o = {}) =>
	figures({
		ais: { lines, reportedTo: "2026-09-30", fileDate: "2026-12-27" },
		...o,
	});

describe("payers against holdings", () => {
	test("suggested by name, linked once confirmed", () => {
		expect(figures().payers).toMatchObject([
			{ status: "suggested", holdingIds: ["1"], link: null },
		]);
		const confirmed = link({
			names: ["ALPHA FINANCE"],
			tans: [],
			holdingIds: ["1"],
		});
		expect(figures({ links: [confirmed] }).payers[0]).toMatchObject({
			status: "linked",
			holdingIds: ["1"],
		});
	});

	test("a link is found by any TAN, then by name", () => {
		const byTan = link({ holdingIds: ["1"] });
		expect(
			withLines([omega({ payer: "OMEGA RENAMED" })], { links: [byTan] })
				.payers[0]?.status,
		).toBe("linked");
		expect(
			withLines([omega({ payerId: "NEWT01234E", payer: "OMEGA LTD" })], {
				links: [byTan],
			}).payers[0]?.status,
		).toBe("linked");
	});

	test("ignored, unmatched, and what isn't interest", () => {
		const r = withLines(
			[
				omega(),
				line({ payer: "SIGMA", payerId: "SIGM01234E", amount: 5 }),
				line({
					payer: "A MILL",
					payerId: "MILL01234E",
					category: "dividend",
					amount: 4,
				}),
				line({
					payer: "EMPLOYER",
					payerId: "EMPL01234E",
					category: "salary",
					amount: 90000,
					tds: 9000,
				}),
			],
			{ links: [link({ ignored: "gone" })] },
		);
		expect(r.payers.map((p) => [p.payer, p.status])).toEqual([
			["EMPLOYER", "not_compared"],
			["OMEGA LIMITED", "ignored"],
			["SIGMA", "unmatched"],
			["A MILL", "not_compared"],
		]);
		expect(r).toMatchObject({
			interest: 605,
			tds: 60,
			salary: { amount: 90000, tds: 9000 },
		});
	});

	test("told it is none of the holdings, it isn't suggested again", () => {
		const none = link({ names: ["ALPHA FINANCE"], tans: [], none: true });
		expect(figures({ links: [none] }).payers[0]).toMatchObject({
			status: "unmatched",
			holdingIds: [],
		});
	});

	test("a trust or dividend payer may be a holding of another kind, and is never flagged when it isn't", () => {
		const reit = line({ category: "business_trust", amount: 6000 });
		expect(
			withLines([reit], { investments: [holding({ type: "other" })] })
				.payers[0],
		).toMatchObject({ status: "suggested", holdingIds: ["1"] });
		// a bond doesn't pay dividends
		expect(withLines([reit]).payers[0]).toMatchObject({
			status: "not_compared",
			holdingIds: [],
		});
	});

	test("two payers behind one holding are weighed together", () => {
		const links = [
			link({ holdingIds: ["1"] }),
			link({
				id: "8",
				names: ["SIGMA"],
				tans: ["SIGM01234E"],
				holdingIds: ["1"],
			}),
		];
		const r = withLines(
			[
				omega({ amount: 2000 }),
				line({ payer: "SIGMA", payerId: "SIGM01234E", amount: 4000 }),
			],
			{ links },
		);
		expect(r.payers.map((p) => p.worthACheck)).toEqual([false, false]);
	});

	test("a link to a holding that is gone is no link", () => {
		expect(
			withLines([omega()], { links: [link({ holdingIds: ["77"] })] }).payers[0]
				?.status,
		).toBe("unmatched");
	});

	test("growth, tax-free and other people's holdings are never candidates", () => {
		for (const o of [
			{ incomeClass: "growth" as const },
			{ taxFree: true },
			{ ownerId: "5" },
			{ active: false },
		])
			expect(figures({ investments: [holding(o)] })).toMatchObject({
				payers: [{ status: "unmatched" }],
				missing: [],
			});
		expect(
			figures({ investments: [holding({ ownerId: "5" })], personId: "5" })
				.payers[0]?.status,
		).toBe("suggested");
	});

	test("amounts are only worth a check past double or half of what today's rate gives", () => {
		// six months at ₹1,000
		for (const [amount, check] of [
			[11900, false],
			[12100, true],
			[3100, false],
			[2900, true],
		] as const)
			expect(withLines([line({ amount })]).payers[0]).toMatchObject({
				worthACheck: check,
			});
		expect(Math.round((figures().payers[0]?.expected ?? 0) / 100)).toBe(60);
	});

	test("expected starts with the holding", () => {
		const r = figures({ investments: [holding({ startDate: "2026-09-01" })] });
		expect(Math.round((r.payers[0]?.expected ?? 0) / 100)).toBe(10);
	});
});

describe("holdings the AIS doesn't have", () => {
	const missing = (h: Partial<Investment>, o = {}) =>
		figures({ investments: [holding({ id: "2", name: "Zeta", ...h })], ...o });
	test("a bond is listed, unless it is newer than the file or marked fine", () => {
		expect(missing({}).missing).toEqual([{ id: "2", name: "Zeta" }]);
		expect(missing({ startDate: "2026-10-05" }).missing).toEqual([]);
		expect(missing({}, { fine: ["2"] }).missing).toEqual([]);
	});
	test("a payer's holding isn't missing, suggested or linked", () => {
		expect(figures().missing).toEqual([]);
		expect(
			withLines([omega()], { links: [link({ holdingIds: ["1"] })] }).missing,
		).toEqual([]);
	});
	/** the same payments in a file made on `fileDate` */
	const made = (fileDate: string, reportedTo = "2027-03-31") => ({
		today: "2027-08-01",
		ais: { lines: [line({ amount: 6000 })], reportedTo, fileDate },
	});
	test("a bank's interest is only expected in a file made from July", () => {
		for (const type of ["fd", "savings"] as const) {
			expect(missing({ type })).toMatchObject({ missing: [], bankLater: true });
			expect(missing({ type }, made("2027-06-30"))).toMatchObject({
				missing: [],
				bankLater: true,
			});
			expect(missing({ type }, made("2027-07-01"))).toMatchObject({
				missing: [{ id: "2" }],
				bankLater: false,
			});
		}
	});
	test("an old file is never read as covering the rest of the year", () => {
		// The December file, looked at after the year has ended.
		const old = { ...made("2026-12-27", "2026-09-30") };
		expect(missing({ startDate: "2026-12-01" }, old).missing).toEqual([]);
		const [p] = figures(old).payers;
		expect(Math.round((p?.expected ?? 0) / 100)).toBe(60);
		expect(p?.worthACheck).toBe(false);
	});
	test("bank interest is on its way even when nothing at all is reported yet", () => {
		expect(
			missing(
				{ type: "fd" },
				{ ais: { lines: [], reportedTo: null, fileDate: "2026-12-27" } },
			),
		).toMatchObject({ missing: [], bankLater: true });
	});
	test("other kinds of holding aren't expected in it", () => {
		expect(missing({ type: "other" })).toMatchObject({
			missing: [],
			bankLater: false,
		});
	});
	test("with nothing reported yet, nothing is missing", () => {
		expect(
			missing(
				{},
				{ ais: { lines: [], reportedTo: null, fileDate: "2026-12-27" } },
			).missing,
		).toEqual([]);
		expect(missing({}, { ais: null }).missing).toEqual([]);
	});
});

test("which years are compared with holdings", () => {
	const at = (today: string, hasReturn = false) =>
		figures({ today, hasReturn }).compared;
	expect(at("2027-03-31")).toBe("current");
	expect(at("2027-04-01")).toBe("just_ended");
	expect(at("2027-12-31")).toBe("just_ended");
	expect(at("2028-01-01")).toBeNull();
	expect(at("2027-08-01", true)).toBeNull();
	expect(at("2027-03-01", true)).toBe("current");
	expect(figures({ today: "2028-01-01" })).toMatchObject({
		payers: [{ status: "not_compared" }],
		missing: [],
	});
});

test("just after the year, a bond that matured during it still counts as held", () => {
	const matured = [holding({ maturityDate: "2026-12-01" })];
	expect(
		figures({ investments: matured, today: "2027-06-01" }).payers[0]?.status,
	).toBe("suggested");
	expect(
		figures({ investments: matured, today: "2026-12-27" }).payers[0]?.status,
	).toBe("unmatched");
});

test("tax paid counts for the year it is for", () => {
	const paid = (forFy: string, amount: number) =>
		line({
			source: "paid",
			category: null,
			payer: "",
			payerId: null,
			forFy,
			amount,
		});
	expect(withLines([paid("FY2025-26", 900), paid("FY2026-27", 50)]).paid).toBe(
		50,
	);
});

describe("what TDS is still likely", () => {
	// ₹1,000 a month, of which a tenth has been deducted, and six months to go
	const likely = (o = {}) => Math.round((figures(o).likely ?? -1) / 10);
	test("goes on as it has, to the end of the year", () => {
		expect(likely()).toBe(60);
	});
	test("stops when the holding matures", () => {
		expect(
			likely({ investments: [holding({ maturityDate: "2026-12-30" })] }),
		).toBe(30);
	});
	test("a payer that deducts nothing, and a holding nobody has reported, add nothing", () => {
		expect(withLines([line({ amount: 6000, tds: 0 })]).likely).toBe(0);
		expect(
			figures({ investments: [holding(), holding({ id: "2", name: "Zeta" })] })
				.likely,
		).toBe(figures().likely);
	});
	test("two payers behind one holding share it", () => {
		const links = [
			link({ holdingIds: ["1"] }),
			link({
				id: "8",
				names: ["SIGMA"],
				tans: ["SIGM01234E"],
				holdingIds: ["1"],
			}),
		];
		const r = withLines(
			[
				omega({ amount: 3000, tds: 300 }),
				line({ payer: "SIGMA", payerId: "SIGM01234E", amount: 3000, tds: 300 }),
			],
			{ links },
		);
		expect(Math.round((r.likely ?? 0) / 10)).toBe(60);
	});
	test("unknown without a last date, and for a year that is over", () => {
		expect(
			figures({ ais: { lines: [], reportedTo: null, fileDate: "2026-12-27" } })
				.likely,
		).toBeNull();
		expect(figures({ today: "2027-04-01" }).likely).toBeNull();
	});
});

test("holdings marked fine are listed, to be able to take it back", () => {
	const r = figures({
		investments: [holding({ id: "2", name: "Zeta" })],
		fine: ["2", "99"],
	});
	expect(r.fine).toEqual([{ id: "2", name: "Zeta" }]);
});

describe("stillToCover", () => {
	// ₹30L salary: every extra rupee is taxed at 30% and 4% cess
	const me = {
		inputs: {
			salary: 3_000_000,
			otherIncome: 0,
			capitalGains: ZERO_CG,
			deductions: ZERO_DEDUCTIONS,
		},
		regime: "new" as const,
	};
	const cover = (
		lines: TaxLine[],
		o: {
			notes?: PaidNote[];
			links?: PayerLink[];
			investments?: Investment[];
			people?: Person[];
			more?: { personId: string; lines: TaxLine[]; links: PayerLink[] }[];
		} = {},
	) =>
		stillToCover({
			fy: "FY2026-27",
			today: "2026-12-27",
			me,
			rulesFy: "FY2026-27",
			investments: o.investments ?? [holding()],
			people: o.people ?? [],
			files: [
				{ personId: null, lines, links: o.links ?? [] },
				...(o.more ?? []),
			],
			notes: o.notes ?? [],
		});
	const at = (income: number) => income * 0.312;

	test("a year of what is held, less what was taken on it", () => {
		const r = cover([line({ amount: 6000, tds: 600 })]);
		expect(r.income).toBe(12000);
		expect(r.tax).toBeCloseTo(at(12000), 2);
		expect(r).toMatchObject({ taken: 600, paid: 0 });
		expect(r.left).toBeCloseTo(at(12000) - 600, 2);
	});

	test("income from a payer that isn't held any more adds its tax too", () => {
		for (const links of [
			[],
			[link({ ignored: "gone" })],
			[link({ ignored: "other" })],
			[link({ holdingIds: ["77"] })],
		])
			expect(cover([omega()], { links })).toMatchObject({
				income: 12600,
				taken: 60,
			});
	});

	test("linked to a holding that has matured, it still adds", () => {
		const investments = [
			holding(),
			holding({ id: "3", name: "Done", maturityDate: "2026-08-01" }),
		];
		expect(
			cover([omega()], { investments, links: [link({ holdingIds: ["3"] })] }),
		).toMatchObject({ income: 12600 });
	});

	test("not mine adds neither the income nor the tax taken", () => {
		expect(
			cover([omega()], { links: [link({ ignored: "not_mine" })] }),
		).toMatchObject({ income: 12000, taken: 0 });
	});

	test("dividends and the like add; the salary and its tax stay out; tax collected is credit", () => {
		expect(
			cover([
				line({
					category: "dividend",
					payer: "A MILL",
					payerId: "MILL01234E",
					amount: 1000,
				}),
				line({
					category: "salary",
					payer: "EMPLOYER",
					payerId: "EMPL01234E",
					amount: 900000,
					tds: 90000,
				}),
				line({
					source: "tcs",
					category: "tcs",
					payer: "A SHOP",
					payerId: "SHOP01234E",
					tds: 40,
				}),
			]),
		).toMatchObject({ income: 13000, taken: 40 });
	});

	test("a held payer's dividends still add on top of its interest", () => {
		expect(
			cover([
				line({ amount: 6000, tds: 600 }),
				line({ category: "dividend", amount: 100 }),
			]),
		).toMatchObject({ income: 12100, taken: 600 });
	});

	test("a trust or dividend payer that is a holding isn't counted twice; an FD's bank paying dividends still adds", () => {
		const trust = line({ category: "business_trust", amount: 6000, tds: 600 });
		expect(
			cover([trust], { investments: [holding({ type: "other" })] }),
		).toMatchObject({ income: 12000, taken: 600 });
		expect(
			cover([trust], { investments: [holding({ type: "fd" })] }),
		).toMatchObject({ income: 18000, taken: 600 });
	});

	test("told it is none of the holdings, a payer's interest adds", () => {
		const none = link({ names: ["ALPHA FINANCE"], tans: [], none: true });
		expect(
			cover([line({ amount: 6000, tds: 600 })], { links: [none] }),
		).toMatchObject({ income: 18000, taken: 600 });
	});

	test("in a spouse's name but taxed as the owner's: their file's tax counts here", () => {
		const people: Person[] = [
			{ id: "5", name: "Asha", relation: "spouse" },
			{ id: "6", name: "Meera", relation: "parent" },
		];
		const investments = [
			holding({ ownerId: "5", countsInPlan: true }),
			holding({ id: "2", name: "Zeta", ownerId: "6" }),
		];
		const more = [
			{ personId: "5", lines: [line({ amount: 6000, tds: 600 })], links: [] },
			{
				personId: "6",
				lines: [
					line({
						payer: "ZETA",
						payerId: "ZETA01234E",
						amount: 6000,
						tds: 500,
					}),
				],
				links: [],
			},
		];
		expect(cover([], { people, investments, more })).toMatchObject({
			income: 12000,
			taken: 600,
		});
	});

	describe("tax the owner says they paid", () => {
		const note = (id: string, amount: number): PaidNote => ({
			id,
			amount,
			date: "2026-12-10",
		});
		const listed = (amount: number, forFy = "FY2026-27") =>
			line({
				source: "paid",
				category: null,
				payer: "",
				payerId: null,
				date: "2026-12-14",
				forFy,
				amount,
			});
		const paid = (lines: TaxLine[], notes: PaidNote[]) => {
			const r = cover(lines, { notes });
			return [r.paid, r.notes.map((n) => n.inAis)];
		};
		test("counts at once, until the AIS has it", () => {
			expect(paid([], [note("1", 500)])).toEqual([500, [false]]);
			expect(paid([listed(500)], [note("1", 500)])).toEqual([500, [true]]);
			expect(paid([listed(300)], [note("1", 500)])).toEqual([800, [false]]);
		});
		test("two equal payments are two, and the AIS takes them one by one", () => {
			const two = [note("1", 500), note("2", 500)];
			expect(paid([], two)).toEqual([1000, [false, false]]);
			expect(paid([listed(500)], two)).toEqual([1000, [true, false]]);
			expect(paid([listed(500), listed(500)], two)).toEqual([
				1000,
				[true, true],
			]);
		});
		test("an equal instalment from another quarter is another payment", () => {
			const june = { ...listed(500), date: "2026-06-14" };
			expect(paid([june], [note("1", 500)])).toEqual([1000, [false]]);
			// each finds its own, whichever was noted first
			const december = { ...listed(500), date: "2026-12-12" };
			expect(
				paid(
					[june, december],
					[note("1", 500), { ...note("2", 500), date: "2026-06-15" }],
				),
			).toEqual([1000, [true, true]]);
			// a file that gives no date can only go by the amount
			expect(paid([{ ...listed(500), date: null }], [note("1", 500)])).toEqual([
				500,
				[true],
			]);
		});
		test("a payment for another year isn't this one", () => {
			expect(paid([listed(500, "FY2025-26")], [note("1", 500)])).toEqual([
				500,
				[false],
			]);
		});
	});

	test("tax paid for this year comes off, and it never goes below nothing", () => {
		const paid = line({
			source: "paid",
			category: null,
			payer: "",
			payerId: null,
			forFy: "FY2026-27",
			amount: 99999,
		});
		expect(cover([paid])).toMatchObject({ paid: 99999, left: 0 });
	});
});

test("how much of a year an AIS can speak for", () => {
	const reach = (reportedTo: string | null, fileDate: string | null) =>
		aisReach("FY2025-26", { reportedTo, fileDate });
	expect(reach("2026-03-31", "2026-07-01")).toBe("whole");
	// by July everyone has reported, whenever they last paid
	expect(reach("2026-02-10", "2026-07-01")).toBe("whole");
	expect(reach("2026-03-31", "2026-06-30")).toBe("to_march");
	expect(reach("2026-03-31", null)).toBe("to_march");
	expect(reach("2026-03-30", "2026-06-30")).toBe("part");
	expect(reach(null, null)).toBe("part");
});

test("an estimate is given to the hundred", () => {
	expect(aboutRupees(27_460)).toBe(27_500);
	expect(aboutRupees(-4_210)).toBe(-4_200);
	expect(Object.is(aboutRupees(-30), 0)).toBe(true);
});

describe("leftOnFiling", () => {
	const FY = "FY2025-26";
	const inputs = {
		salary: 3_000_000,
		otherIncome: 77,
		capitalGains: ZERO_CG,
		deductions: ZERO_DEDUCTIONS,
	};
	const pay = (tds: number, amount = 3_000_000) =>
		line({
			category: "salary",
			payer: "EMPLOYER",
			payerId: "EMPL01234E",
			amount,
			tds,
		});
	const base = {
		fy: FY,
		links: [],
		me: { inputs, regime: "new" as const },
		notes: [],
	};
	const file = (
		lines: TaxLine[],
		o: Partial<Parameters<typeof leftOnFiling>[0]> = {},
	) => {
		const r = leftOnFiling({ ...base, lines, ...o });
		if (!r) throw new Error("no figure");
		return r;
	};
	const taxOn = (otherIncome: number, regime: "old" | "new" = "new", o = {}) =>
		computeRegime({ ...inputs, otherIncome, ...o }, regime, FY).totalTax;

	test("the AIS's income, less all the tax taken on it", () => {
		const r = file([
			pay(400_000),
			line({ amount: 6000, tds: 600 }),
			omega({ category: "dividend", amount: 1000, tds: 0 }),
			line({
				source: "tcs",
				category: "tcs",
				payer: "A SHOP",
				payerId: "SHOP01234E",
				amount: 50_000,
				tds: 40,
			}),
		]);
		expect(r).toMatchObject({
			salary: 3_000_000,
			otherIncome: 7000,
			taken: 400_640,
			paid: 0,
			regime: "new",
		});
		expect(r.tax).toBeCloseTo(taxOn(7000), 2);
		expect(r.left).toBeCloseTo(taxOn(7000) - 400_640, 2);
		expect(r.left).toBeGreaterThan(0);
	});

	test("too much taken comes back; exactly enough leaves nothing", () => {
		const tax = taxOn(0);
		expect(file([pay(tax + 5000)]).left).toBeCloseTo(-5000, 2);
		expect(file([pay(tax)]).left).toBeCloseTo(0, 2);
	});

	test("what isn't theirs counts for nothing, what is gone or other still does", () => {
		const with_ = (ignored: PayerLink["ignored"]) =>
			file([pay(0), omega()], { links: [link({ ignored })] });
		expect(with_("not_mine")).toMatchObject({ otherIncome: 0, taken: 0 });
		expect(with_("gone")).toMatchObject({ otherIncome: 600, taken: 60 });
		expect(with_("other")).toMatchObject({ otherIncome: 600, taken: 60 });
	});

	test("tax paid comes off once, whether the AIS, a note or both have it", () => {
		const paid = (amount: number, forFy = FY) =>
			line({
				source: "paid",
				category: null,
				payer: "",
				payerId: null,
				date: "2026-03-14",
				forFy,
				amount,
			});
		const note = (id: string, amount: number, date = "2026-03-12") => ({
			id,
			amount,
			date,
		});
		const notes = [note("1", 5000), note("2", 700, "2026-07-10")];
		expect(file([pay(0), paid(5000)], { notes }).paid).toBe(5700);
		expect(file([pay(0)], { notes }).paid).toBe(5700);
		expect(file([pay(0), paid(300, "FY2024-25")]).paid).toBe(0);
		expect(file([pay(0), paid(5000)], { notes }).notes).toMatchObject([
			{ id: "1", inAis: true },
			{ id: "2", inAis: false },
		]);
	});

	test("the regime they chose, else the cheaper one", () => {
		const me = (regime: "old" | null) => ({
			inputs: {
				...inputs,
				deductions: { ...ZERO_DEDUCTIONS, s80c: 150_000, hra: 900_000 },
			},
			regime,
		});
		const { deductions } = me(null).inputs;
		expect(file([pay(0)], { me: me("old") })).toMatchObject({
			regime: "old",
			tax: taxOn(0, "old", { deductions }),
		});
		const cheaper = Math.min(
			taxOn(0, "old", { deductions }),
			taxOn(0, "new", { deductions }),
		);
		expect(file([pay(0)], { me: me(null) }).tax).toBe(cheaper);
	});

	test("gains come from what was typed", () => {
		const capitalGains = { ...ZERO_CG, equityStcg: 100_000 };
		const r = file([pay(0)], {
			me: { inputs: { ...inputs, capitalGains }, regime: "new" },
		});
		expect(r.tax).toBe(taxOn(0, "new", { capitalGains }));
	});

	test("income in another name but taxed as theirs adds, and so does the tax taken on it", () => {
		const alone = file([pay(400_000)]);
		const r = file([pay(400_000)], { clubbed: { income: 12_000, tds: 1200 } });
		expect(r).toMatchObject({ otherIncome: 12_000, taken: 401_200 });
		expect(r.left).toBeCloseTo(alone.left + taxOn(12_000) - taxOn(0) - 1200, 2);
	});

	test("without the salary in the AIS there is no figure: the tax taken on it is missing too", () => {
		expect(leftOnFiling({ ...base, lines: [omega()] })).toBeNull();
		expect(
			leftOnFiling({
				...base,
				lines: [pay(400_000)],
				links: [link({ names: ["EMPLOYER"], tans: [], ignored: "not_mine" })],
			}),
		).toBeNull();
	});
});

describe("clubbedIncome", () => {
	const people: Person[] = [
		{ id: "5", name: "Asha", relation: "spouse" },
		{ id: "6", name: "Meera", relation: "parent" },
	];
	const theirs = holding({ ownerId: "5", countsInPlan: true });
	const lines = [line({ amount: 6000, tds: 600, date: "2026-03-31" })];
	const of = (o: {
		investments?: Investment[];
		lines?: TaxLine[] | null;
		links?: PayerLink[];
		fileDate?: string;
		today?: string;
	}) =>
		clubbedIncome({
			fy: "FY2025-26",
			today: o.today ?? "2026-07-10",
			investments: o.investments ?? [theirs],
			people,
			files:
				o.lines === null
					? []
					: [
							{
								personId: "5",
								lines: o.lines ?? lines,
								links: o.links ?? [],
								reportedTo: "2025-12-31",
								fileDate: o.fileDate ?? "2026-07-02",
							},
						],
		});

	test("what the holding's payers reported in the other person's file", () => {
		expect(of({ lines: [...lines, omega()] })).toEqual({
			income: 6000,
			tds: 600,
			leavesOut: [],
		});
	});
	test("someone's own money isn't the owner's", () => {
		for (const h of [
			holding({ ownerId: "5", countsInPlan: false }),
			holding({ ownerId: "6" }),
			holding({ ownerId: "5", countsInPlan: true, taxFree: true }),
			holding({ ownerId: "5", countsInPlan: true, startDate: "2026-04-02" }),
			holding({ ownerId: "5", countsInPlan: true, maturityDate: "2025-03-01" }),
		])
			expect(of({ investments: [h], lines: null })).toEqual({
				income: 0,
				tds: 0,
				leavesOut: [],
			});
	});
	test("says whose is missing: no file, not in it, a file that stops early, or too long ago to compare", () => {
		expect(of({ lines: null }).leavesOut).toEqual(["Asha"]);
		expect(of({ lines: [omega()] })).toEqual({
			income: 0,
			tds: 0,
			leavesOut: ["Asha"],
		});
		expect(of({ fileDate: "2026-05-01" })).toEqual({
			income: 6000,
			tds: 600,
			leavesOut: ["Asha"],
		});
		expect(of({ today: "2027-02-01" }).leavesOut).toEqual(["Asha"]);
	});
	test("set aside as not theirs, it adds nothing", () => {
		const links = [
			link({ names: ["ALPHA FINANCE"], tans: [], ignored: "not_mine" }),
		];
		expect(of({ links }).income).toBe(0);
	});
});

describe("compareReturn", () => {
	const filed = (
		o: Partial<ItrFigures> = {},
		claims: [tan: string, tds: number][] = [],
	) => ({
		figures: {
			totalIncome: 0,
			salary: 0,
			interest: 0,
			dividends: 0,
			tax: 0,
			interestCharged: 0,
			tds: 0,
			taxPaid: 0,
			balance: 0,
			regime: "new" as const,
			...o,
		},
		lines: claims.map(([payerId, tds]) =>
			line({ source: "claimed", category: null, payer: "", payerId, tds }),
		),
	});

	test("TDS payer by payer, past a rupee", () => {
		const reported = [
			line({ tds: 654 }),
			omega({ tds: 100 }),
			line({ payer: "SIGMA", payerId: "SIGM01234E", tds: 30 }),
		];
		expect(
			compareReturn(
				reported,
				filed({}, [
					["ABCD01234E", 750],
					["OMEG01234E", 101],
					["GONE01234E", 9],
				]),
			).tds,
		).toEqual([
			{
				payer: "ALPHA FINANCE LIMITED",
				tan: "ABCD01234E",
				claimed: 750,
				reported: 654,
			},
			{ payer: "SIGMA", tan: "SIGM01234E", claimed: 0, reported: 30 },
			{ payer: null, tan: "GONE01234E", claimed: 9, reported: 0 },
		]);
	});

	test("income by kind, past a hundred, counted once", () => {
		const reported = [
			line({
				category: "salary",
				payer: "EMPLOYER",
				payerId: "EMPL01234E",
				amount: 1000,
			}),
			line({ category: "deposit", amount: 200 }),
			line({
				source: "reported",
				category: "deposit",
				payerId: null,
				amount: 5000,
			}),
			line({
				category: "dividend",
				payer: "A MILL",
				payerId: "MILL01234E",
				amount: 90,
			}),
			line({
				category: "commission",
				payer: "AGENT",
				payerId: "AGEN01234E",
				amount: 700,
			}),
		];
		const r = compareReturn(
			reported,
			filed({ salary: 1000, interest: 5700, dividends: 0 }),
		);
		expect(r.income).toEqual([
			{ kind: "interest", filed: 5700, reported: 5000 },
		]);
		expect(r.commission).toBe(700);
	});
});
