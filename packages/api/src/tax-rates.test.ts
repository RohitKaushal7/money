import { beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Context } from "./context";

process.env.SKIP_ENV_VALIDATION = "1";
process.env.DATA_DIR = mkdtempSync(join(tmpdir(), "money-tax-rates-"));
process.env.BETTER_AUTH_URL = "http://localhost:3000";
process.env.BETTER_AUTH_SECRET = "test-secret-test-secret-test-secret-0123";

const { createRouterClient } = await import("@orpc/server");
const { coverageSnapshots } = await import("@money/db");
const { provisionUserApp } = await import("@money/db/migrate");
const { appRouter } = await import("./routers/index");
const { appDbFor, controlDb } = await import("./db");
const { migrateLiveControlDb } = await import("./testing/control-db");

async function user(uid: string) {
	await provisionUserApp(uid);
	const c = createRouterClient(appRouter, {
		context: {
			session: { user: { id: uid } },
			controlDb: controlDb(),
			unlockToken: null,
			via: undefined,
			batchId: undefined,
		} as unknown as Context,
	});
	await c.tax.setKpiConfig({ enabled: true, rateOverride: 0.3 });
	await c.plan.addRecurring({ name: "Rent", amount: 10_000 });
	return c;
}

/** ₹12,000 a year, ₹1,000 a month. */
const fd = {
	type: "fd",
	incomeClass: "income",
	payout: "cash",
	currentValue: 120_000,
	annualRate: 0.1,
} as const;

beforeAll(async () => {
	await migrateLiveControlDb();
});

describe("coverage after tax", () => {
	test("each holding is taxed at its own rate", async () => {
		const c = await user("rates-1");
		const taxed = await c.plan.addInvestment({ ...fd, name: "Taxed" });
		await c.plan.addInvestment({ ...fd, name: "Exempt", taxFree: true });
		expect((await c.plan.ladder()).fixed.income).toBeCloseTo(1_700, 6);
		expect((await c.plan.wealth()).annualReturn).toBeCloseTo(1_700 * 12, 4);

		const parent = await c.people.add({ name: "Asha", relation: "parent" });
		await c.plan.updateInvestment({
			id: Number(taxed.id),
			ownerId: Number(parent.id),
		});
		expect((await c.plan.ladder()).fixed.income).toBeCloseTo(2_000, 6);
		expect((await c.plan.wealth()).annualReturn).toBeCloseTo(2_000 * 12, 4);
	});

	test("their own uncounted money raises the rate on what the owner holds with them", async () => {
		const c = await user("rates-2");
		const ownerId = Number(
			(await c.people.add({ name: "Asha", relation: "parent" })).id,
		);
		await c.plan.addInvestment({ ...fd, name: "Gift", ownerId });
		expect((await c.plan.ladder()).fixed.income).toBeCloseTo(1_000, 6);
		await c.plan.addInvestment({
			...fd,
			name: "Their own",
			ownerId,
			countsInPlan: false,
			currentValue: 30_000_000,
		});
		const { income } = (await c.plan.ladder()).fixed;
		expect(income).toBeLessThan(900);
		expect(income).toBeGreaterThan(700);
	});

	test("months recorded before the setting existed don't jump", async () => {
		const c = await user("rates-3");
		const added = await c.plan.addInvestment({
			...fd,
			name: "Exempt",
			taxFree: true,
		});
		await c.plan.ladder(); // records this month
		const db = appDbFor("rates-3");
		const [now] = await db.select().from(coverageSnapshots);
		const plan = JSON.parse(now?.planJson ?? "{}");
		// last month's row, as the app stored it before these fields existed
		for (const i of plan.investments) {
			delete i.taxFree;
			delete i.countsInPlan;
		}
		expect(plan.investments[0].id).toBe(added.id);
		await db
			.insert(coverageSnapshots)
			.values({ month: "2020-01", planJson: JSON.stringify(plan) });
		const history = await c.plan.coverageHistory();
		expect(history).toHaveLength(2);
		for (const point of history) {
			expect(point.fixed.income).toBeCloseTo(1_000, 6);
		}
	});

	test("the switch off still means pre-tax", async () => {
		const c = await user("rates-4");
		await c.plan.addInvestment({ ...fd, name: "Taxed" });
		await c.tax.setKpiConfig({ enabled: false });
		expect((await c.plan.ladder()).fixed.income).toBeCloseTo(1_000, 6);
		expect((await c.plan.wealth()).annualReturn).toBeCloseTo(12_000, 4);
	});
});
