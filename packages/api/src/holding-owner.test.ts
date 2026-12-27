import { beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Context } from "./context";

process.env.SKIP_ENV_VALIDATION = "1";
process.env.DATA_DIR = mkdtempSync(join(tmpdir(), "money-holding-owner-"));
process.env.BETTER_AUTH_URL = "http://localhost:3000";
process.env.BETTER_AUTH_SECRET = "test-secret-test-secret-test-secret-0123";

const { createRouterClient } = await import("@orpc/server");
const { coverageSnapshots } = await import("@money/db");
const { provisionUserApp } = await import("@money/db/migrate");
const { istToday } = await import("@money/shared/notifications");
const { appRouter } = await import("./routers/index");
const { appDbFor, controlDb } = await import("./db");
const { openReminders } = await import("./notifications/engine");
const { migrateLiveControlDb } = await import("./testing/control-db");

async function user(uid: string) {
	await provisionUserApp(uid);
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
type Client = Awaited<ReturnType<typeof user>>;

const fd = {
	type: "fd",
	incomeClass: "income",
	payout: "cash",
	interestCadence: "monthly",
} as const;
const asha = async (c: Client) =>
	Number((await c.people.add({ name: "Asha", relation: "parent" })).id);
const daysAhead = (n: number) => {
	const d = new Date(`${istToday()}T00:00:00Z`);
	d.setUTCDate(d.getUTCDate() + n);
	return d.toISOString().slice(0, 10);
};

beforeAll(async () => {
	await migrateLiveControlDb();
});

describe("someone else's own money", () => {
	test("never reaches the owner's coverage, wealth, net worth or history", async () => {
		const c = await user("own-1");
		await c.plan.addInvestment({
			...fd,
			name: "Mine",
			principal: 100_000,
			currentValue: 100_000,
			annualRate: 0.07,
		});
		await c.plan.addRecurring({ name: "Rent", amount: 10_000 });
		const look = async () => ({
			ladder: await c.plan.ladder(),
			wealth: await c.plan.wealth(),
			networth: await c.networth.today(),
			snapshot: (await appDbFor("own-1").select().from(coverageSnapshots)).map(
				(r) => r.planJson,
			),
		});
		const before = await look();
		expect(before.networth.invested).toBe(100_000);

		const ownerId = await asha(c);
		const theirs = { ...fd, ownerId, countsInPlan: false };
		await c.plan.addInvestment({
			...theirs,
			name: "Their FD",
			currentValue: 5_000_000,
			annualRate: 0.065,
		});
		await c.plan.addInvestment({
			...theirs,
			name: "Their old FD",
			currentValue: 300_000,
			maturityDate: "2020-01-01",
		});

		expect(await look()).toEqual(before);
		expect(await c.plan.investments()).toHaveLength(3);
	});
});

describe("the owner, tax-free and counts-in-plan settings", () => {
	test("an unrelated edit leaves them alone", async () => {
		const c = await user("own-2");
		const ownerId = await asha(c);
		const added = await c.plan.addInvestment({
			...fd,
			name: "FD",
			ownerId,
			taxFree: true,
			countsInPlan: false,
		});
		const edited = await c.plan.updateInvestment({
			id: Number(added.id),
			currentValue: 1,
		});
		expect(edited).toMatchObject({
			currentValue: 1,
			ownerId: String(ownerId),
			taxFree: true,
			countsInPlan: false,
		});
	});

	test("a new holding is the owner's, taxable and counted", async () => {
		const c = await user("own-3");
		const added = await c.plan.addInvestment({ ...fd, name: "FD" });
		expect(added.ownerId).toBeUndefined();
		expect(added).toMatchObject({ taxFree: false, countsInPlan: true });
	});

	test("an unknown person is refused, and null gives the holding back to the owner", async () => {
		const c = await user("own-4");
		await expect(
			c.plan.addInvestment({ ...fd, name: "FD", ownerId: 999 }),
		).rejects.toMatchObject({ code: "BAD_REQUEST" });
		const ownerId = await asha(c);
		const added = await c.plan.addInvestment({ ...fd, name: "FD", ownerId });
		const id = Number(added.id);
		await expect(
			c.plan.updateInvestment({ id, ownerId: 999 }),
		).rejects.toMatchObject({ code: "BAD_REQUEST" });
		expect(
			(await c.plan.updateInvestment({ id, ownerId: null }))?.ownerId,
		).toBeUndefined();
	});

	test("a holding whose person is gone can still be edited", async () => {
		const c = await user("own-9");
		const ownerId = await asha(c);
		const id = Number(
			(await c.plan.addInvestment({ ...fd, name: "FD", ownerId })).id,
		);
		await c.plan.deleteInvestment({ id });
		const [deleted] = await c.changes.list();
		await c.people.remove({ id: ownerId });
		await c.changes.undo({ id: deleted?.id ?? 0 });
		// the sheet sends the owner back with every save
		const edited = await c.plan.updateInvestment({
			id,
			ownerId,
			currentValue: 5,
		});
		expect(edited).toMatchObject({ currentValue: 5, ownerId: String(ownerId) });
	});

	test("a change of owner can be undone", async () => {
		const c = await user("own-5");
		const ownerId = await asha(c);
		const id = Number((await c.plan.addInvestment({ ...fd, name: "FD" })).id);
		await c.plan.updateInvestment({ id, ownerId });
		const [last] = await c.changes.list();
		await c.changes.undo({ id: last?.id ?? 0 });
		expect((await c.plan.investments())[0]?.ownerId).toBeUndefined();
	});
});

test("reconcile expects interest only from holdings in the owner's own name", async () => {
	const c = await user("own-6");
	const ownerId = await asha(c);
	const paying = { ...fd, principal: 120_000, annualRate: 0.1 };
	await c.plan.addInvestment({ ...paying, name: "Theirs", ownerId });
	await c.plan.addInvestment({
		...paying,
		name: "Mine, uncounted",
		countsInPlan: false,
	});
	const month = await c.reconcile.month({});
	expect(month.events.map((e) => e.name)).toEqual(["Mine, uncounted"]);
	const [summary] = await c.reconcile.history({ months: 1 });
	expect(summary?.expectedAmount).toBe(1_000);
});

test("reminders name the person, and skip stale values for money that isn't counted", async () => {
	const c = await user("own-7");
	const ownerId = await asha(c);
	const added = await c.plan.addInvestment({
		...fd,
		name: "FD",
		ownerId,
		countsInPlan: false,
		maturityDate: daysAhead(5),
	});
	await c.plan.addInvestment({
		name: "Their fund",
		type: "mutual_fund",
		incomeClass: "growth",
		ownerId,
		countsInPlan: false,
	});
	const open = await openReminders("own-7", daysAhead(0));
	expect(open.map((r) => [r.title, r.url])).toEqual([
		["FD (Asha) matures in 5 days", `/tax?holding=${added.id}`],
	]);
	// far enough ahead that every counted fund would be asking for a new value
	const later = await openReminders("own-7", daysAhead(200));
	expect(later.filter((r) => r.kind === "holding_value_stale")).toEqual([]);
});

test("the CSV export says whose each holding is", async () => {
	const c = await user("own-8");
	const ownerId = await asha(c);
	await c.plan.addInvestment({ ...fd, name: "Mine", taxFree: true });
	await c.plan.addInvestment({
		...fd,
		name: "Theirs",
		ownerId,
		countsInPlan: false,
	});
	const [header, mine, theirs] = (await c.export.investments()).csv.split(
		"\r\n",
	);
	expect(header).toEndWith(",owner,tax_free,counts_in_plan");
	expect(mine).toEndWith(",,true,true");
	expect(theirs).toEndWith(",Asha,false,false");
});
