import { beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Context } from "./context";

process.env.SKIP_ENV_VALIDATION = "1";
process.env.DATA_DIR = mkdtempSync(join(tmpdir(), "money-tax-forecast-"));
process.env.BETTER_AUTH_URL = "http://localhost:3000";
process.env.BETTER_AUTH_SECRET = "test-secret-test-secret-test-secret-0123";

const { createRouterClient } = await import("@orpc/server");
const { currencies } = await import("@money/db");
const { provisionUserApp } = await import("@money/db/migrate");
const { TAX_YEARS } = await import("@money/shared");
const { appRouter } = await import("./routers/index");
const { appDbFor, controlDb } = await import("./db");
const { mcpMetaOf } = await import("./mcp/meta");
const { currentFy, resolveMyTax } = await import("./tax-profile");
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

const fd = {
	type: "fd",
	incomeClass: "income",
	currentValue: 1_000_000,
	annualRate: 0.1,
} as const;
const SALARY = { salaryIncome: 3_000_000, regimeChoice: "new" as const };

beforeAll(async () => {
	await migrateLiveControlDb();
});

describe("tax.forecast", () => {
	test("works for someone who has saved nothing, and leaves their KPI rate alone", async () => {
		const c = await user("fc-empty");
		await c.plan.addInvestment({ ...fd, name: "FD" });
		const f = await c.tax.forecast({});
		expect(f).toMatchObject({
			fy: currentFy(),
			profileFy: null,
			salary: null,
			saving: null,
		});
		expect(f.people.map((p) => p.id)).toEqual([null]);
		expect(f.people[0]?.taxable).toBeCloseTo(100_000, 2);
		expect(Number.isFinite(f.totalTax)).toBe(true);
		expect((await c.plan.ladder()).fixed.income).toBeCloseTo(
			(100_000 * (1 - 0.312)) / 12,
			4,
		);
	});

	test("a holding in another currency is converted before it is taxed", async () => {
		await controlDb()
			.insert(currencies)
			.values({ code: "XTS", symbol: "T", rateToInr: 80, enabled: false })
			.onConflictDoUpdate({ target: currencies.code, set: { rateToInr: 80 } });
		const c = await user("fc-fx");
		const p = await c.people.add({
			name: "Asha",
			relation: "parent",
			pan: "ABCPK1234L",
		});
		await c.plan.addInvestment({
			...fd,
			name: "Foreign",
			currency: "XTS",
			currentValue: 1_000,
			annualRate: 0.05,
			ownerId: Number(p.id),
		});
		const f = await c.tax.forecast({});
		const theirs = f.people.find((x) => x.id === p.id);
		expect(theirs?.taxable).toBeCloseTo(4_000, 6);
		expect(theirs?.panMasked).toBe("XXXPK1234L");
		expect(JSON.stringify(f)).not.toContain("ABCPK1234L");
	});

	test("moves show the saving and change nothing", async () => {
		const c = await user("fc-moves");
		await c.tax.upsert({ fy: currentFy(), ...SALARY });
		const p = await c.people.add({ name: "Asha", relation: "parent" });
		const h = await c.plan.addInvestment({ ...fd, name: "FD" });
		const before = [await c.plan.investments(), await c.changes.list()];
		const f = await c.tax.forecast({
			moves: [{ holdingId: Number(h.id), ownerId: Number(p.id) }],
		});
		expect(f.saving).toBeCloseTo(31_200, 2);
		expect(f.totalTax).toBeCloseTo(0, 2);
		expect([await c.plan.investments(), await c.changes.list()]).toEqual(
			before,
		);
	});

	test("the saving is what the owner's bill really drops by when the regime flips", async () => {
		const c = await user("fc-flip");
		await c.tax.upsert({
			fy: currentFy(),
			salaryIncome: 1_300_000,
			basicSalary: 1_000_000,
			hraReceived: 400_000,
			rentPaid: 600_000,
			metro: true,
			deductions: { s80c: 150_000, s80d: 25_000 },
		});
		const p = await c.people.add({ name: "Asha", relation: "parent" });
		const h = await c.plan.addInvestment({ ...fd, name: "FD" });
		const bill = async (otherIncome: number) => {
			await c.tax.upsert({ fy: currentFy(), otherIncome });
			const r = await c.tax.compute({ fy: currentFy() });
			return Math.min(r.old.totalTax, r.new.totalTax);
		};
		const real = (await bill(100_000)) - (await bill(0));
		const f = await c.tax.forecast({
			moves: [{ holdingId: Number(h.id), ownerId: Number(p.id) }],
		});
		expect(f.saving).toBeCloseTo(real, 2);
	});

	test("a move naming something that doesn't exist is refused", async () => {
		const c = await user("fc-bad");
		const h = await c.plan.addInvestment({ ...fd, name: "FD" });
		await expect(
			c.tax.forecast({ moves: [{ holdingId: 999, ownerId: null }] }),
		).rejects.toThrow(/999/);
		await expect(
			c.tax.forecast({ moves: [{ holdingId: Number(h.id), ownerId: 888 }] }),
		).rejects.toThrow(/888/);
	});

	test("on 1 April last year's salary and the latest rules carry over", async () => {
		const c = await user("fc-april");
		const latest = Object.keys(TAX_YEARS).sort().at(-1) as string;
		await c.tax.upsert({ fy: latest, ...SALARY });
		const my = await resolveMyTax(
			appDbFor("fc-april"),
			"fc-april",
			"FY2099-00",
		);
		expect(my).toMatchObject({
			salary: 3_000_000,
			profileFy: latest,
			rulesFy: latest,
			currentFy: "FY2099-00",
		});
		expect(my.inputs.salary).toBe(3_000_000);
	});

	test("is offered to MCP clients as a read", () => {
		const meta = mcpMetaOf(appRouter.tax.forecast);
		expect(meta?.kind).toBe("read");
		expect(meta?.description).toContain("full year at today's holdings");
	});
});
