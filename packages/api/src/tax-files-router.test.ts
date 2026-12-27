import { beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	type AisFile,
	fyLabelForDate,
	type ItrFile,
	readAis,
	readItr,
} from "@money/shared";
import {
	ais,
	itr,
	PAN,
	reported,
	taxPaid,
	tds,
} from "@money/shared/testing/tax-files";
import type { Context } from "./context";

process.env.SKIP_ENV_VALIDATION = "1";
process.env.DATA_DIR = mkdtempSync(join(tmpdir(), "money-tax-files-"));
process.env.BETTER_AUTH_URL = "http://localhost:3000";
process.env.BETTER_AUTH_SECRET = "test-secret-test-secret-test-secret-0123";

const { createRouterClient } = await import("@orpc/server");
const {
	changeLog,
	investments,
	people,
	settings,
	taxFiles,
	taxLines,
	taxPayers,
	taxProfiles,
} = await import("@money/db");
const { provisionUserApp } = await import("@money/db/migrate");
const { istToday } = await import("@money/shared/notifications");
const { appRouter } = await import("./routers/index");
const { appDbFor, controlDb } = await import("./db");
const { loadOfficial } = await import("./tax-files-store");
const { migrateLiveControlDb } = await import("./testing/control-db");

const clientFor = (uid: string) =>
	createRouterClient(appRouter, {
		context: {
			session: { user: { id: uid } },
			controlDb: controlDb(),
			unlockToken: null,
			via: undefined,
			batchId: undefined,
		} as unknown as Context,
	});
const client = clientFor("tax-u");
const db = () => appDbFor("tax-u");

// The current year's figures depend on today, so the made-up files are for whichever year that is.
const FY = fyLabelForDate(istToday());
const START = Number(FY.slice(2, 6));
const YEAR = FY.slice(2);
const APRIL = `30/04/${START}`;
const MUM = "BCDPK1234M";

beforeAll(async () => {
	await migrateLiveControlDb();
	await provisionUserApp("tax-u");
	await provisionUserApp("tax-other");
});
beforeEach(async () => {
	for (const t of [
		taxLines,
		taxFiles,
		taxPayers,
		investments,
		people,
		taxProfiles,
		changeLog,
	])
		await db().delete(t);
	await db().delete(settings);
	await client.tax.upsert({
		fy: FY,
		regimeChoice: "new",
		salaryIncome: 3_000_000,
	});
	await db().delete(changeLog);
});

const aisFile = (o: Parameters<typeof ais>[0] = {}): AisFile => {
	const r = readAis(ais({ year: YEAR, ...o }));
	if (!r.ok) throw new Error(r.reason);
	return r.file;
};
const itrFile = (o: Parameters<typeof itr>[0] = {}): ItrFile => {
	const r = readItr(itr(o));
	if (!r.ok) throw new Error(r.reason);
	return r.file;
};
const alpha = (
	tan = "ABCD01234E",
	name = "ALPHA FINANCE LIMITED",
	paid = "1,000",
	cut = "100",
) => tds("ITO", "TDS-393", name, tan, [[APRIL, paid, cut]]);
const bond = async (o: Partial<typeof investments.$inferInsert> = {}) => {
	const [row] = await db()
		.insert(investments)
		.values({
			name: "Alpha",
			type: "bond",
			incomeClass: "income",
			currentValue: 100000,
			annualRate: 0.12,
			...o,
		})
		.returning();
	return row?.id as number;
};
const official = (personId?: number) =>
	client.taxFiles.official({ fy: FY, personId });

describe("saving", () => {
	test("a file, and what it says next to the holdings", async () => {
		const id = await bond();
		expect(
			await client.taxFiles.save({
				file: aisFile({
					tds: [alpha()],
					paid: [taxPaid([[YEAR, "500", APRIL]])],
				}),
				personId: null,
			}),
		).toMatchObject({ replaced: false });
		const r = await official();
		expect(r.files.ais).toMatchObject({
			fy: FY,
			reportedTo: `${START}-04-30`,
			panMasked: "XXXPK1234L",
		});
		expect(r.figures).toMatchObject({
			interest: 1000,
			tds: 100,
			paid: 500,
			payers: [{ status: "suggested", holdingIds: [String(id)] }],
		});
		expect(r.cover).toMatchObject({ income: 12000, taken: 100, paid: 500 });
		expect(r.cover?.left).toBeCloseTo(12000 * 0.312 - 600, 2);
	});

	test("next quarter's file replaces it, and links hold though the payer changed its name and TAN", async () => {
		const id = await bond();
		await client.taxFiles.save({
			file: aisFile({ tds: [alpha()] }),
			personId: null,
		});
		const payerId = (await official()).figures?.payers[0]?.link?.id;
		await client.taxFiles.link({
			links: [{ payerId: Number(payerId), holdingIds: [id] }],
		});

		const longer = "ALPHA FINANCE LIMITED M G ROAD";
		for (const next of [
			[alpha("NEWT01234E", longer, "2,000", "200")],
			[alpha("NEWT01234E", "RENAMED CREDIT LIMITED", "3,000", "300")],
		]) {
			expect(
				await client.taxFiles.save({ file: aisFile({ tds: next }) }),
			).toMatchObject({ replaced: true });
			expect((await official()).figures?.payers).toMatchObject([
				{ status: "linked", holdingIds: [String(id)] },
			]);
		}
		expect((await official()).figures?.interest).toBe(3000);
		expect(await db().select().from(taxFiles)).toHaveLength(1);
		expect(await db().select().from(taxLines)).toHaveLength(1);
		expect(await db().select().from(taxPayers)).toHaveLength(1);
	});

	test("a return of the same year sits beside the AIS, and the two are compared", async () => {
		await client.taxFiles.save({
			file: aisFile({
				year: "2025-26",
				label: "Financial Year",
				tds: [alpha("ABCD01234E", "ALPHA FINANCE LIMITED", "10,000", "900")],
				sft: [reported("DIV", "SFT-015", "A MILL", [["4,000"]])],
			}),
			personId: null,
		});
		await client.taxFiles.save({ file: itrFile() });
		const r = await client.taxFiles.official({ fy: "FY2025-26" });
		expect(r.returned).toMatchObject({ tax: 110000, balance: 7500 });
		expect(r.differences?.tds).toContainEqual({
			payer: "ALPHA FINANCE LIMITED",
			tan: "ABCD01234E",
			claimed: 1000,
			reported: 900,
		});
		expect(r.differences?.income.map((i) => i.kind)).toEqual([
			"salary",
			"interest",
		]);
		expect(r.cover).toBeNull();
	});

	test("refuses what a file can't hold", async () => {
		const file = aisFile({ tds: [alpha()] });
		const [l] = file.lines;
		if (!l) throw new Error("no line");
		const bad = [
			{ ...file, lines: Array.from({ length: 5001 }, () => l) },
			{ ...file, lines: [{ ...l, amount: -1 }] },
			{ ...file, lines: [{ ...l, tds: Number.POSITIVE_INFINITY }] },
			{ ...file, lines: [{ ...l, date: "2026-02-30" }] },
			{ ...file, fy: "FY2024-25" },
			{ ...file, fy: `FY${START + 1}-${String(START + 2).slice(2)}` },
			{ ...file, pan: "ABCPK" },
			{ ...file, lines: [{ ...l, payerId: MUM }] },
		];
		for (const f of bad)
			await expect(
				client.taxFiles.save({ file: f, personId: null }),
			).rejects.toMatchObject({ code: "BAD_REQUEST" });
		expect(await db().select().from(taxFiles)).toHaveLength(0);
	});

	test("a big file fits", async () => {
		const file = aisFile({ tds: [alpha()] });
		const lines = Array.from(
			{ length: 5000 },
			() => file.lines[0] as (typeof file.lines)[number],
		);
		await client.taxFiles.save({ file: { ...file, lines }, personId: null });
		expect((await official()).figures?.interest).toBe(5_000_000);
	});
});

describe("whose file it is", () => {
	const mum = async (pan?: string) =>
		Number(
			(
				await client.people.add({
					name: "Asha",
					relation: "parent",
					...(pan && { pan }),
				})
			).id,
		);

	test("unknown at first, then known by its PAN", async () => {
		const id = await mum();
		expect(await client.taxFiles.whose({ pan: PAN })).toMatchObject({
			known: false,
			me: true,
			people: [{ id: String(id) }],
		});
		await expect(client.taxFiles.save({ file: aisFile() })).rejects.toThrow(
			/Whose/,
		);
		await client.taxFiles.save({ file: aisFile(), personId: null });
		expect(await client.taxFiles.whose({ pan: PAN })).toEqual({
			known: true,
			personId: null,
			name: null,
		});

		expect(await client.taxFiles.whose({ pan: MUM })).toMatchObject({
			known: false,
			me: false,
		});
		await client.taxFiles.save({
			file: aisFile({ pan: MUM, tds: [alpha()] }),
			personId: id,
		});
		expect(await client.taxFiles.whose({ pan: MUM })).toEqual({
			known: true,
			personId: id,
			name: "Asha",
		});
		expect((await client.people.list())[0]?.panMasked).toBe("XXXPK1234M");
		expect((await official(id)).figures?.interest).toBe(1000);
		expect((await official(id)).cover).toBeNull();
		expect((await official()).figures?.interest).toBe(0);
	});

	test("a file never lands on someone with another PAN", async () => {
		const id = await mum(MUM);
		await client.taxFiles.save({ file: aisFile(), personId: null });
		for (const [pan, personId] of [
			[PAN, id],
			[MUM, null],
			["CDEPK1234N", null],
			["CDEPK1234N", id],
			["CDEPK1234N", 999],
		] as const)
			await expect(
				client.taxFiles.save({ file: aisFile({ pan }), personId }),
			).rejects.toMatchObject({ code: "CONFLICT" });
		// known: no need to say whose
		await client.taxFiles.save({ file: aisFile({ pan: MUM }) });
		expect(
			(await client.taxFiles.list()).map((f) => f.personId).sort(),
		).toEqual([String(id), null]);
	});

	test("the owner's own PAN can't be given to someone else", async () => {
		await client.taxFiles.save({ file: aisFile(), personId: null });
		await expect(
			client.people.add({ name: "Asha", relation: "parent", pan: PAN }),
		).rejects.toMatchObject({ code: "CONFLICT" });
		const id = await mum();
		await expect(client.people.update({ id, pan: PAN })).rejects.toMatchObject({
			code: "CONFLICT",
		});
	});

	test("saved under the wrong person: not mine takes it back, and asks again", async () => {
		await client.taxFiles.save({
			file: aisFile({ tds: [alpha()] }),
			personId: null,
		});
		await client.taxFiles.notMine({ personId: null });
		expect(await client.taxFiles.list()).toEqual([]);
		expect(await db().select().from(taxLines)).toHaveLength(0);
		expect(await client.taxFiles.whose({ pan: PAN })).toMatchObject({
			known: false,
			me: true,
		});

		const id = await mum();
		await client.taxFiles.save({ file: aisFile(), personId: id });
		await client.taxFiles.notMine({ personId: id });
		expect((await client.people.list())[0]?.panMasked).toBeUndefined();
	});

	test("someone with files can't be removed", async () => {
		const id = await mum();
		await client.taxFiles.save({ file: aisFile(), personId: id });
		await expect(client.people.remove({ id })).rejects.toThrow(/tax file/);
		const [file] = await client.taxFiles.list();
		await client.taxFiles.remove({ id: Number(file?.id) });
		expect(await client.people.remove({ id })).toEqual({ ok: true });
	});
});

describe("settling a difference", () => {
	const first = async () => {
		await client.taxFiles.save({
			file: aisFile({ tds: [alpha()] }),
			personId: null,
		});
		return Number((await official()).figures?.payers[0]?.link?.id);
	};

	test("ignored and back, linked and unlinked", async () => {
		const holding = await bond({ name: "Something else" });
		const payerId = await first();
		const status = async () => (await official()).figures?.payers[0]?.status;
		expect(await status()).toBe("unmatched");
		await client.taxFiles.ignore({ payerId, reason: "gone" });
		expect(await status()).toBe("ignored");
		await client.taxFiles.link({ links: [{ payerId, holdingIds: [holding] }] });
		expect(await status()).toBe("linked");
		await client.taxFiles.ignore({ payerId, reason: "not_mine" });
		await client.taxFiles.ignore({ payerId, reason: null });
		expect(await status()).toBe("unmatched");
	});

	test("none of these: a wrong suggestion stays away, until it is asked about again", async () => {
		await bond();
		const payerId = await first();
		const status = async () => (await official()).figures?.payers[0]?.status;
		expect(await status()).toBe("suggested");
		await client.taxFiles.link({ links: [{ payerId, holdingIds: [] }] });
		expect(await status()).toBe("unmatched");
		await client.taxFiles.save({ file: aisFile({ tds: [alpha()] }) });
		expect(await status()).toBe("unmatched");
		await client.taxFiles.ignore({ payerId, reason: "gone" });
		await client.taxFiles.ignore({ payerId, reason: null });
		expect(await status()).toBe("suggested");
	});

	test("only to a holding in that person's name", async () => {
		const asha = Number(
			(await client.people.add({ name: "Asha", relation: "parent" })).id,
		);
		const hers = await bond({ name: "Hers", ownerId: asha });
		const payerId = await first();
		for (const holdingIds of [[hers], [9999]])
			await expect(
				client.taxFiles.link({ links: [{ payerId, holdingIds }] }),
			).rejects.toMatchObject({ code: "BAD_REQUEST" });
		await expect(
			client.taxFiles.link({ links: [{ payerId: 9999, holdingIds: [] }] }),
		).rejects.toMatchObject({ code: "BAD_REQUEST" });
	});

	test("a holding that isn't in the file can be marked fine, for that year", async () => {
		const id = await bond({ name: "Zeta" });
		await first();
		const missing = async () =>
			(await official()).figures?.missing.map((m) => m.name);
		expect(await missing()).toEqual(["Zeta"]);
		await client.taxFiles.fine({ fy: FY, holdingId: id, fine: true });
		expect(await missing()).toEqual([]);
		await client.taxFiles.fine({ fy: FY, holdingId: id, fine: false });
		expect(await missing()).toEqual(["Zeta"]);
	});
});

test("no PAN, payer or amount reaches the change log or an answer", async () => {
	await client.taxFiles.save({
		file: aisFile({
			tds: [alpha("ABCD01234E", "ALPHA FINANCE LIMITED", "4,321", "432")],
		}),
		personId: null,
	});
	const log = await db().select().from(changeLog);
	expect(log.map((c) => [c.procedure, c.input])).toEqual([
		["taxFiles.save", { kind: "ais", fy: FY, personId: null, lines: 1 }],
	]);
	const answers = JSON.stringify([
		await client.taxFiles.list(),
		await official(),
		await client.taxFiles.whose({ pan: PAN }),
		log,
	]);
	expect(answers).not.toContain(PAN);
});

test("importing moves none of the owner's own figures", async () => {
	await bond();
	const all = async () => [
		await client.plan.ladder(),
		await client.plan.wealth(),
		(await client.networth.today()).value,
		await client.tax.forecast({}),
		await client.plan.investments(),
	];
	const before = await all();
	await client.taxFiles.save({
		file: aisFile({ tds: [alpha()] }),
		personId: null,
	});
	expect(await all()).toEqual(before);
});

test("a salary of 0 is no salary", async () => {
	await bond();
	await client.tax.upsert({ fy: FY, salaryIncome: 0 });
	expect((await official()).cover).toBeNull();
	expect((await client.tax.compute({ fy: FY })).salarySaved).toBe(false);
	expect((await client.tax.forecast({})).salary).toBeNull();
});

test("without a salary there is nothing to work the rest out from", async () => {
	await db().delete(taxProfiles);
	await client.taxFiles.save({
		file: aisFile({ tds: [alpha()] }),
		personId: null,
	});
	expect((await official()).cover).toBeNull();
});

test("no files: what the holdings add, with nothing taken yet", async () => {
	await bond();
	expect(await official()).toMatchObject({
		files: { ais: null, itr: null },
		figures: null,
		cover: { income: 12000, taken: 0, paid: 0, notes: [] },
		returned: null,
		differences: null,
	});
});

describe("tax the owner says they paid", () => {
	const today = istToday();
	const paidIn = (amount: number) =>
		aisFile({
			paid: [
				taxPaid([[YEAR, String(amount), today.split("-").reverse().join("/")]]),
			],
		});

	test("counts at once, and gives way to the AIS", async () => {
		await bond();
		await client.taxFiles.addPayment({ fy: FY, amount: 700, date: today });
		const note = { amount: 700, date: today, inAis: false };
		expect((await official()).cover).toMatchObject({
			paid: 700,
			notes: [note],
		});
		await client.taxFiles.save({ file: paidIn(700), personId: null });
		expect((await official()).cover).toMatchObject({
			paid: 700,
			notes: [{ ...note, inAis: true }],
		});
	});

	test("two equal ones are two, and either can be taken back", async () => {
		await client.taxFiles.addPayment({ fy: FY, amount: 700, date: today });
		await client.taxFiles.addPayment({ fy: FY, amount: 700, date: today });
		const [first, second] = (await official()).cover?.notes ?? [];
		expect(first?.id).not.toBe(second?.id);
		await client.taxFiles.removePayment({ id: Number(first?.id) });
		expect((await official()).cover?.notes).toMatchObject([{ id: second?.id }]);
	});

	test("refuses what can't be", async () => {
		for (const bad of [
			{ amount: 0, date: today },
			{ amount: 5, date: `${START - 1}-05-01` },
			{ amount: 5, date: `${START + 5}-05-01` },
		])
			await expect(
				client.taxFiles.addPayment({ fy: FY, ...bad }),
			).rejects.toMatchObject({ code: "BAD_REQUEST" });
	});
});

describe("what is left to pay on filing", () => {
	const LAST = "FY2025-26";
	const salary = (cut: string) =>
		tds(
			"SAL",
			"TDS-192",
			"EMPLOYER LIMITED",
			"EMPL01234E",
			[["31/03/2026", "30,00,000", cut]],
			"Salary",
		);
	const last = (o: Partial<AisFile> = {}, cut = "4,00,000"): AisFile => ({
		...aisFile({
			year: "2025-26",
			label: "Financial Year",
			tds: [salary(cut)],
		}),
		fileDate: "2026-07-02",
		...o,
	});
	const filing = async (file: AisFile) => {
		await client.taxFiles.save({ file, personId: null });
		return (await client.taxFiles.official({ fy: LAST })).filing;
	};

	test("tax on the AIS's income, less what was taken and paid", async () => {
		const before = await filing(last());
		expect(before).toMatchObject({
			salary: 3_000_000,
			taken: 400_000,
			paid: 0,
			banksIn: true,
		});
		expect(before?.left).toBe((before?.tax ?? 0) - 400_000);
		// tax for a year is mostly paid after it ends
		await client.taxFiles.addPayment({
			fy: LAST,
			amount: 5000,
			date: "2026-07-10",
		});
		const { filing: after } = await client.taxFiles.official({ fy: LAST });
		expect(after).toMatchObject({ paid: 5000, notes: [{ inAis: false }] });
		expect(after?.left).toBe((before?.left ?? 0) - 5000);
	});

	test("that year's own regime and gains, not this year's", async () => {
		await client.tax.upsert({ fy: FY, regimeChoice: "old", salaryIncome: 1 });
		expect((await filing(last()))?.regime).toBe("new");
		await client.tax.upsert({ fy: LAST, regimeChoice: "old" });
		expect((await filing(last()))?.regime).toBe("old");
	});

	test("made before July with the salary only part way, there is no figure", async () => {
		const early = last({ fileDate: "2026-05-02" });
		const [pay] = early.lines;
		if (!pay) throw new Error("no line");
		const partly = {
			...early,
			lines: [
				{ ...pay, date: "2025-12-31" },
				{ ...pay, category: "interest" as const, amount: 100, tds: 10 },
			],
		};
		expect(await filing(partly)).toBeNull();
		expect((await client.taxFiles.official({ fy: LAST })).filingGap).toBe(
			"salary_stops_early",
		);
		// by July everyone has reported: they left, or weren't paid
		expect(await filing({ ...partly, fileDate: "2026-07-01" })).not.toBeNull();
	});

	test("what a spouse holds for them counts, or is said to be left out", async () => {
		const asha = Number(
			(await client.people.add({ name: "Asha", relation: "spouse" })).id,
		);
		const before = await filing(last());
		await bond({ ownerId: asha, countsInPlan: true });
		expect((await client.taxFiles.official({ fy: LAST })).filing).toMatchObject(
			{ otherIncome: 0, leavesOut: ["Asha"] },
		);
		await client.taxFiles.save({
			file: {
				...last(),
				pan: MUM,
				lines: aisFile({
					year: "2025-26",
					label: "Financial Year",
					tds: [
						tds("ITO", "TDS-193", "ALPHA FINANCE LIMITED", "ABCD01234E", [
							["31/03/2026", "12,000", "1,200"],
						]),
					],
				}).lines,
			},
			personId: asha,
		});
		// holdings are only compared until the December after
		const at = async (today: string) =>
			(
				await loadOfficial(
					{ appDb: db(), controlDb: controlDb(), uid: "tax-u" },
					LAST,
					null,
					today,
				)
			).filing;
		expect(await at("2026-07-10")).toMatchObject({
			otherIncome: 12_000,
			taken: (before?.taken ?? 0) + 1200,
			leavesOut: [],
		});
		expect((await at("2027-01-10"))?.leavesOut).toEqual(["Asha"]);
	});

	test("made before July, it says the banks may be missing", async () => {
		expect(await filing(last({ fileDate: "2026-05-02" }))).toMatchObject({
			banksIn: false,
		});
	});

	test("none for an AIS that stops early or has no salary, once filed, this year, or for someone else", async () => {
		const early = { fileDate: "2026-05-02", reportedTo: "2025-12-31" };
		const gap = async () =>
			(await client.taxFiles.official({ fy: LAST })).filingGap;
		expect(await filing(last(early))).toBeNull();
		expect(await gap()).toBe("stops_early");
		expect(await filing({ ...last(), lines: [] })).toBeNull();
		expect(await gap()).toBe("no_salary");
		expect(await filing(last())).not.toBeNull();
		expect(await gap()).toBeNull();
		await client.taxFiles.save({ file: itrFile() });
		expect(await filing(last())).toBeNull();
		expect(await gap()).toBeNull();
		await client.taxFiles.save({
			file: aisFile({ tds: [alpha()] }),
			personId: null,
		});
		expect((await official()).filing).toBeNull();
		const mum = await client.people.add({ name: "Meera", relation: "parent" });
		expect(
			(
				await client.taxFiles.official({
					fy: LAST,
					personId: Number(mum.id),
				})
			).filing,
		).toBeNull();
	});
});

describe("one figure for the year's other income", () => {
	const compute = () => client.tax.compute({ fy: FY });

	test("worked out from holdings and the AIS, unless one is typed", async () => {
		await bond();
		await client.taxFiles.save({
			file: aisFile({ tds: [alpha("SIGM01234E", "SIGMA LIMITED")] }),
			personId: null,
		});
		const worked = (await official()).cover?.income as number;
		expect(worked).toBe(13000);
		const auto = await compute();
		expect(auto).toMatchObject({
			salarySaved: true,
			otherIncome: { value: worked, from: "holdings", workedOut: worked },
		});
		expect(auto.new.grossIncome).toBe(3_000_000 + worked);

		await client.tax.upsert({ fy: FY, otherIncome: 50000 });
		expect(await compute()).toMatchObject({
			otherIncome: { value: 50000, from: "typed", workedOut: worked },
			new: { grossIncome: 3_050_000 },
		});
		// what is left to pay never follows the typed one
		expect((await official()).cover?.income).toBe(worked);

		await client.tax.upsert({ fy: FY, otherIncome: null });
		expect((await compute()).otherIncome.from).toBe("holdings");
	});

	test("without a salary it is the holdings' alone, and says none is saved", async () => {
		await bond();
		await db().delete(taxProfiles);
		expect(await compute()).toMatchObject({
			salarySaved: false,
			otherIncome: { value: 12000, from: "holdings" },
		});
	});

	test("a past year keeps the sum from statements", async () => {
		await bond();
		if (FY === "FY2025-26") return;
		expect((await client.tax.compute({ fy: "FY2025-26" })).otherIncome).toEqual(
			{ value: 0, from: "statements", workedOut: null },
		);
	});

	test("the after-tax rate, coverage and forecast are what they were", async () => {
		await bond();
		const all = async () => [
			await client.tax.getKpiConfig(),
			await client.plan.ladder(),
			await client.tax.forecast({}),
		];
		const before = await all();
		await compute();
		await client.taxFiles.addPayment({ fy: FY, amount: 5, date: istToday() });
		expect(await all()).toEqual(before);
	});
});

test("one user's files are never another's", async () => {
	await client.taxFiles.save({
		file: aisFile({ tds: [alpha()] }),
		personId: null,
	});
	const other = clientFor("tax-other");
	expect(await other.taxFiles.list()).toEqual([]);
	const [file] = await client.taxFiles.list();
	await other.taxFiles.remove({ id: Number(file?.id) });
	expect(await client.taxFiles.list()).toHaveLength(1);
});
