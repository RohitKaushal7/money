import { beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

process.env.SKIP_ENV_VALIDATION = "1";
process.env.DATA_DIR = mkdtempSync(join(tmpdir(), "money-notif-engine-"));
process.env.BETTER_AUTH_URL = "http://localhost:3000";
process.env.BETTER_AUTH_SECRET = "test-secret-test-secret-test-secret-0123";

const { provisionUserApp } = await import("@money/db/migrate");
const { investments, recurringExpenses } = await import("@money/db");
const { istToday } = await import("@money/shared/notifications");
const { eq, sql } = await import("drizzle-orm");
const { appDbFor } = await import("../db");
const { openReminders, unscheduled } = await import("./engine");
const { userDuckdbPath } = await import("@money/analytics");
const { listRecurring } = await import("../routers/plan");

const uid = "engine-u";

function addDays(iso: string, n: number): string {
	const d = new Date(`${iso}T00:00:00Z`);
	d.setUTCDate(d.getUTCDate() + n);
	return d.toISOString().slice(0, 10);
}

beforeAll(async () => {
	await provisionUserApp(uid);
});

describe("openReminders", () => {
	test("opens a due subscription and a stale holding; fixing the holding closes it", async () => {
		const db = appDbFor(uid);
		const today = istToday();
		await db.insert(recurringExpenses).values({
			name: "Netflix",
			amount: 649,
			cadence: "monthly",
			startDate: addDays(today, 1 - 30),
		});
		// a monthly expense started 30 days ago may fall on a day other than tomorrow; pin via start date day-of-month
		const tomorrow = addDays(today, 1);
		await db
			.update(recurringExpenses)
			.set({ startDate: `2020-01-${tomorrow.slice(8)}` })
			.where(eq(recurringExpenses.name, "Netflix"));
		const [inv] = await db
			.insert(investments)
			.values({
				name: "Index fund",
				type: "equity",
				incomeClass: "growth",
				valuationSource: "manual",
				currentValue: 1000,
			})
			.returning();
		await db.run(
			sql`UPDATE investments SET updated_at = ${Date.now() - 40 * 86_400_000} WHERE id = ${inv?.id}`,
		);

		const open = await openReminders(uid, today);
		const kinds = open.map((r) => r.kind).sort();
		expect(kinds).toContain("holding_value_stale");
		expect(kinds).toContain("subscription_due");
		expect(open.every((r) => r.isNew)).toBe(true);

		await db
			.update(investments)
			.set({ currentValue: 2000 })
			.where(eq(investments.id, inv?.id ?? 0));
		const after = await openReminders(uid, today);
		expect(after.map((r) => r.kind)).not.toContain("holding_value_stale");
	});
});

describe("concurrency", () => {
	test("two overlapping openReminders for a fresh reminder both resolve", async () => {
		const u = "engine-race";
		await provisionUserApp(u);
		const today = istToday();
		await appDbFor(u)
			.insert(recurringExpenses)
			.values({
				name: "Race",
				amount: 10,
				cadence: "monthly",
				startDate: `2020-01-${addDays(today, 1).slice(8)}`,
			});
		const [x, y] = await Promise.all([
			openReminders(u, today),
			openReminders(u, today),
		]);
		expect(x.map((r) => r.kind)).toContain("subscription_due");
		expect(y.map((r) => r.kind)).toContain("subscription_due");
	});
});

describe("unscheduled", () => {
	test("lists an undated expense", async () => {
		const db = appDbFor(uid);
		await db
			.insert(recurringExpenses)
			.values({ name: "Gym", amount: 500, cadence: "monthly" });
		const list = unscheduled(await listRecurring(db), istToday());
		expect(list.map((e) => e.name)).toEqual(["Gym"]);
	});
});

describe("analytics failures", () => {
	test("a corrupt analytics file leaves other reminders and no import reminder", async () => {
		const bad = "engine-bad";
		await provisionUserApp(bad);
		const db = appDbFor(bad);
		const today = istToday();
		await db.insert(recurringExpenses).values({
			name: "Netflix",
			amount: 649,
			cadence: "monthly",
			startDate: `2020-01-${addDays(today, 1).slice(8)}`,
		});
		const path = userDuckdbPath(process.env.DATA_DIR as string, bad);
		mkdirSync(dirname(path), { recursive: true });
		writeFileSync(path, "this is not a duckdb file".repeat(50));
		const open = await openReminders(bad, today);
		const kinds = open.map((r) => r.kind);
		expect(kinds).toContain("subscription_due");
		expect(kinds).not.toContain("statement_import_due");
	});
});
