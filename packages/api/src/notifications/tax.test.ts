import { beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AisFile, ItrFile } from "@money/shared";
import type { Context } from "../context";

process.env.SKIP_ENV_VALIDATION = "1";
process.env.DATA_DIR = mkdtempSync(join(tmpdir(), "money-notif-tax-"));
process.env.BETTER_AUTH_URL = "http://localhost:3000";
process.env.BETTER_AUTH_SECRET = "test-secret-test-secret-test-secret-0123";

const { createRouterClient } = await import("@orpc/server");
const db_ = await import("@money/db");
const { provisionUserApp } = await import("@money/db/migrate");
const { eq } = await import("drizzle-orm");
const { appRouter } = await import("../routers/index");
const { appDbFor, controlDb } = await import("../db");
const { migrateLiveControlDb } = await import("../testing/control-db");
const { openReminders, writeSetting } = await import("./engine");
const { buildPayloads } = await import("./scheduler");
const { saveTaxFile, addPaidNote, loadOfficial } = await import(
	"../tax-files-store"
);

const uid = "tax-remind";
const db = () => appDbFor(uid);
const client = createRouterClient(appRouter, {
	context: {
		session: { user: { id: uid } },
		controlDb: controlDb(),
		unlockToken: null,
		via: undefined,
		batchId: undefined,
	} as unknown as Context,
});

beforeAll(async () => {
	await migrateLiveControlDb();
	await provisionUserApp(uid);
});
beforeEach(async () => {
	for (const t of [
		db_.taxLines,
		db_.taxFiles,
		db_.taxPayers,
		db_.investments,
		db_.people,
		db_.taxProfiles,
		db_.recurringExpenses,
		db_.notificationLog,
		db_.settings,
	])
		await db().delete(t);
});

/** The tax reminders open on a day, by kind. */
const on = async (today: string) =>
	(await openReminders(uid, today)).filter((r) => r.kind.startsWith("tax_"));
const kinds = async (today: string) => (await on(today)).map((r) => r.kind);

const hold = async (o: Partial<typeof db_.investments.$inferInsert> = {}) => {
	const [row] = await db()
		.insert(db_.investments)
		.values({
			name: "Alpha",
			type: "bond",
			incomeClass: "income",
			currentValue: 1_000_000,
			annualRate: 0.12,
			...o,
		})
		.returning();
	return row?.id as number;
};
const salary = (fy = "FY2026-27") =>
	client.tax.upsert({ fy, regimeChoice: "new", salaryIncome: 3_000_000 });
const fund = (o = {}) =>
	hold({ name: "Fund", type: "mutual_fund", incomeClass: "growth", ...o });

const PAN = "ABCPK1234L";
const ais = (o: Partial<AisFile> = {}): AisFile => ({
	kind: "ais",
	fy: "FY2026-27",
	pan: PAN,
	fileDate: "2027-07-01",
	reportedTo: "2027-03-31",
	lines: [
		{
			source: "tds",
			category: "salary",
			label: null,
			payer: "EMPLOYER",
			payerId: "EMPL01234E",
			amount: 3_000_000,
			tds: 400_000,
			date: "2027-03-31",
			forFy: null,
		},
	],
	skipped: [],
	unread: [],
	...o,
});
const itr: ItrFile = {
	kind: "itr",
	fy: "FY2026-27",
	pan: PAN,
	fileDate: "2027-07-20",
	lines: [],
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
		regime: "new",
	},
};
const DAYS = ["2027-03-10", "2027-04-01", "2027-07-01"];

test("someone who doesn't use the tax page gets none", async () => {
	for (const day of DAYS) expect(await kinds(day)).toEqual([]);
	// holdings alone say nothing of advance tax or a return
	await hold();
	for (const day of DAYS) expect(await kinds(day)).toEqual([]);
});

describe("advance tax", () => {
	test("what is left, until it is noted as paid", async () => {
		await salary();
		await hold();
		const [r] = await on("2027-03-01");
		const { cover } = await loadOfficial(
			{ appDb: db(), controlDb: controlDb(), uid },
			"FY2026-27",
			null,
			"2027-03-01",
		);
		expect(r).toMatchObject({
			key: "tax_advance_due:FY2026-27:1",
			detail: "Import your AIS to see what's already deducted.",
			amountLabel: `₹${Math.round(cover?.left ?? 0).toLocaleString("en-IN")}`,
		});
		await addPaidNote(db(), {
			fy: "FY2026-27",
			amount: 30_000,
			date: "2027-03-05",
		});
		expect(await kinds("2027-03-05")).toEqual([]);
	});

	test("dismissed on the 1st, it is back on the 10th", async () => {
		await salary();
		await hold();
		const [r] = await on("2027-03-01");
		await db()
			.update(db_.notificationLog)
			.set({ dismissedAt: new Date() })
			.where(eq(db_.notificationLog.key, r?.key as string));
		expect(await on("2027-03-09")).toEqual([]);
		expect(await on("2027-03-10")).toMatchObject([
			{ key: "tax_advance_due:FY2026-27:2" },
		]);
	});

	test("an old AIS is named; no salary, no reminder", async () => {
		await hold();
		expect(await kinds("2027-03-01")).toEqual([]);
		await salary();
		await saveTaxFile(
			db(),
			ais({ reportedTo: "2026-09-30", fileDate: "2026-12-27" }),
			null,
		);
		expect((await on("2027-03-01"))[0]?.detail).toBe(
			"Your AIS stops at 30 Sep. Import a newer one first.",
		);
	});
});

test("gains: only with shares or funds of their own still held", async () => {
	const mum = await client.people.add({ name: "Meera", relation: "parent" });
	await fund({ ownerId: Number(mum.id) });
	await fund({ active: false });
	await hold();
	expect(await kinds("2027-03-05")).toEqual([]);
	await fund();
	expect(await on("2027-03-05")).toMatchObject([
		{
			kind: "tax_gains_check",
			key: "tax_gains_check:FY2026-27",
			detail: expect.stringContaining("₹1.25 lakh"),
		},
	]);
});

describe("Form 121", () => {
	const person = async (
		name: string,
		relation: "parent" | "spouse" = "parent",
	) => Number((await client.people.add({ name, relation })).id);

	test("for whoever has room, naming what cuts TDS, even before the year's rules exist", async () => {
		const mum = await person("Meera");
		await hold({ name: "Alpha FD", type: "fd", ownerId: mum });
		await hold({ name: "Beta NCD", type: "ncd", ownerId: mum });
		await hold({ name: "Free", ownerId: mum, taxFree: true });
		await hold({ name: "Savings", type: "savings", ownerId: mum });
		await hold({
			name: "Done",
			type: "fd",
			ownerId: mum,
			maturityDate: "2027-03-20",
		});
		// FY2028-29 has no rules, and won't for a while
		for (const year of ["2027", "2028"])
			expect(
				(await on(`${year}-04-01`)).filter((r) => r.kind === "tax_form_121"),
			).toMatchObject([
				{
					key: `tax_form_121:${mum}:${year}`,
					title: "Give Form 121 for Meera",
					detail: "Alpha FD, Beta NCD. It stops TDS for the new year.",
				},
			]);
	});

	test("not past the limit, not for what is taxed as the owner's, not with nothing that cuts TDS", async () => {
		const rich = await person("Rich");
		await hold({ ownerId: rich, currentValue: 9_000_000 });
		const spouse = await person("Asha", "spouse");
		await hold({ ownerId: spouse });
		const none = await person("Ravi");
		await fund({ ownerId: none });
		expect(await kinds("2027-04-01")).toEqual([]);
	});
});

describe("filing", () => {
	test("asks for the AIS, gives the figure, and closes with the return", async () => {
		await salary();
		expect(await on("2027-07-01")).toMatchObject([
			{
				key: "tax_filing_due:FY2026-27:1",
				detail: "Import the new AIS first.",
				url: "/tax?fy=FY2026-27",
			},
		]);
		await saveTaxFile(db(), ais(), null);
		const [r] = await on("2027-07-01");
		expect(r?.detail).toBeUndefined();
		expect(r?.amountLabel).toMatch(/^about ₹[\d,]+00 left to pay$/);
		await saveTaxFile(db(), itr, null);
		expect(await kinds("2027-07-24")).toEqual([]);
	});

	test("an AIS from before July is asked for again, with no figure", async () => {
		await saveTaxFile(db(), ais({ fileDate: "2027-04-20" }), null);
		const [r] = await on("2027-07-24");
		expect(r).toMatchObject({
			key: "tax_filing_due:FY2026-27:2",
			detail: "Import the new AIS first.",
		});
		expect(r?.amountLabel).toBeUndefined();
	});

	test("an AIS without a salary gives no figure", async () => {
		await saveTaxFile(db(), ais({ lines: [] }), null);
		const [r] = await on("2027-07-01");
		expect(r?.title).toBe("File your return by 31 July");
		expect(r?.amountLabel).toBeUndefined();
		expect(r?.detail).toBeUndefined();
	});
});

test("a tax read that fails leaves every other reminder", async () => {
	await salary();
	await fund();
	await db().insert(db_.recurringExpenses).values({
		name: "Netflix",
		amount: 649,
		cadence: "monthly",
		startDate: "2020-01-06",
	});
	await writeSetting(db(), "tax.paid_notes", [null]);
	const open = (await openReminders(uid, "2027-03-05")).map((r) => r.kind);
	expect(open).toContain("subscription_due");
	expect(open).toContain("tax_gains_check");
	expect(open).not.toContain("tax_advance_due");
});

test("with a PIN set, a push says neither the amount nor the refund", async () => {
	await salary();
	await hold();
	const [march] = await on("2027-03-01");
	await saveTaxFile(db(), ais(), null);
	const [july] = await on("2027-07-01");
	if (!march || !july) throw new Error("missing");
	for (const p of buildPayloads([march, july], true))
		expect(`${p.title} ${p.body}`).not.toContain("₹");
	expect(buildPayloads([july], false)[0]?.body).toContain("₹");
});
