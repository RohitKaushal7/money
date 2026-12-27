import { beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Context } from "./context";

process.env.SKIP_ENV_VALIDATION = "1";
process.env.DATA_DIR = mkdtempSync(join(tmpdir(), "money-notif-router-"));
process.env.BETTER_AUTH_URL = "http://localhost:3000";
process.env.BETTER_AUTH_SECRET = "test-secret-test-secret-test-secret-0123";

const { createRouterClient } = await import("@orpc/server");
const { migrateLiveControlDb } = await import("./testing/control-db");
const { provisionUserApp } = await import("@money/db/migrate");
const { investments, recurringExpenses } = await import("@money/db");
const { istToday } = await import("@money/shared/notifications");
const { sql } = await import("drizzle-orm");
const { appRouter } = await import("./routers/index");
const { controlDb, appDbFor } = await import("./db");

function clientFor(uid: string) {
	return createRouterClient(appRouter, {
		context: {
			session: { user: { id: uid } },
			controlDb: controlDb(),
			unlockToken: null,
			via: undefined,
			batchId: undefined,
		} as unknown as Context,
	});
}

function tomorrowDay(): string {
	const tomorrow = new Date(`${istToday()}T00:00:00Z`);
	tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);
	return tomorrow.toISOString().slice(8, 10);
}

async function seed(uid: string) {
	const db = appDbFor(uid);
	const day = tomorrowDay();
	await db.insert(recurringExpenses).values({
		name: "Netflix",
		amount: 649,
		cadence: "monthly",
		startDate: `2020-01-${day}`,
	});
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
}

beforeAll(async () => {
	// Card fees are read in INR, at the rates in the control DB.
	await migrateLiveControlDb();
	await provisionUserApp("notif-a");
	await provisionUserApp("notif-b");
	await seed("notif-a");
	await provisionUserApp("notif-c");
	await seed("notif-c");
	await provisionUserApp("notif-d");
	const soon = new Date(`${istToday()}T00:00:00Z`);
	soon.setUTCDate(soon.getUTCDate() + 3);
	await appDbFor("notif-d")
		.insert(investments)
		.values({
			name: "FD",
			type: "fd",
			incomeClass: "income",
			valuationSource: "manual",
			maturityDate: soon.toISOString().slice(0, 10),
		});
});

describe("notifications router", () => {
	const a = clientFor("notif-a");

	test("list → markSeen resets newCount", async () => {
		const first = await a.notifications.list();
		expect(first.enabled).toBe(false);
		expect(first.newCount).toBe(2);
		await a.notifications.markSeen();
		const second = await a.notifications.list();
		expect(second.items).toHaveLength(2);
		expect(second.newCount).toBe(0);
	});

	test("dismiss removes a date reminder but refuses a fix reminder", async () => {
		const { items } = await a.notifications.list();
		const stale = items.find((i) => i.kind === "holding_value_stale");
		const due = items.find((i) => i.kind === "subscription_due");
		expect((await a.notifications.dismiss({ key: stale?.key ?? "" })).ok).toBe(
			false,
		);
		expect((await a.notifications.dismiss({ key: due?.key ?? "" })).ok).toBe(
			true,
		);
		const after = await a.notifications.list();
		expect(after.items.map((i) => i.kind)).toEqual(["holding_value_stale"]);
	});

	test("holding_maturing cannot be dismissed and stays listed", async () => {
		const d = clientFor("notif-d");
		const { items } = await d.notifications.list();
		const m = items.find((i) => i.kind === "holding_maturing");
		expect(m).toBeDefined();
		expect((await d.notifications.dismiss({ key: m?.key ?? "" })).ok).toBe(
			false,
		);
		const after = await d.notifications.list();
		expect(after.items.map((i) => i.kind)).toContain("holding_maturing");
	});

	test("setPrefs disables a kind and rejects out-of-range days", async () => {
		const c = clientFor("notif-c");
		const before = await c.notifications.list();
		expect(before.items.map((i) => i.kind)).toContain("subscription_due");
		await c.notifications.setPrefs({
			kind: "subscription_due",
			enabled: false,
		});
		const kinds = (await c.notifications.list()).items.map((i) => i.kind);
		expect(kinds).not.toContain("subscription_due");
		expect(kinds).toContain("holding_value_stale");
		const p = await c.notifications.prefs();
		expect(p.kinds.subscription_due.enabled).toBe(false);
		expect(p.kinds.holding_value_stale.enabled).toBe(true);
		await expect(
			c.notifications.setPrefs({ kind: "subscription_due", days: 400 }),
		).rejects.toThrow(/Input validation failed/);
		await c.notifications.setPrefs({ kind: "subscription_due", days: 5 });
		expect((await c.notifications.prefs()).kinds.subscription_due.days).toBe(5);
		await c.notifications.setPrefs({ kind: "subscription_due", days: null });
		expect((await c.notifications.prefs()).kinds.subscription_due.days).toBe(1);
		await c.notifications.setEnabled({ enabled: true });
		expect((await c.notifications.list()).enabled).toBe(true);
	});

	test("a reminder appearing after markSeen is new", async () => {
		const c = clientFor("notif-c");
		await c.notifications.setPrefs({ kind: "subscription_due", enabled: true });
		await c.notifications.list();
		await c.notifications.markSeen();
		await appDbFor("notif-c")
			.insert(recurringExpenses)
			.values({
				name: "Spotify",
				amount: 119,
				cadence: "monthly",
				startDate: `2020-01-${tomorrowDay()}`,
			});
		const after = await c.notifications.list();
		const fresh = after.items.filter((i) => i.isNew);
		expect(fresh.map((i) => i.title)).toEqual([
			expect.stringContaining("Spotify"),
		]);
		expect(after.newCount).toBe(1);
	});

	test("users never see each other's reminders", async () => {
		const b = clientFor("notif-b");
		expect((await b.notifications.list()).items).toHaveLength(0);
	});
});
