import { beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Context } from "./context";

process.env.SKIP_ENV_VALIDATION = "1";
process.env.DATA_DIR = mkdtempSync(join(tmpdir(), "money-networth-router-"));
process.env.BETTER_AUTH_URL = "http://localhost:3000";
process.env.BETTER_AUTH_SECRET = "test-secret-test-secret-test-secret-0123";

const { createRouterClient } = await import("@orpc/server");
const { provisionUserApp } = await import("@money/db/migrate");
const { appRouter } = await import("./routers/index");
const { controlDb } = await import("./db");
const { migrateLiveControlDb } = await import("./testing/control-db");

const client = createRouterClient(appRouter, {
	context: {
		session: { user: { id: "nw-u" } },
		controlDb: controlDb(),
		unlockToken: null,
		via: undefined,
		batchId: undefined,
	} as unknown as Context,
});

const bond = { type: "bond", incomeClass: "income" } as const;

beforeAll(async () => {
	await migrateLiveControlDb();
	await provisionUserApp("nw-u");
	await client.plan.addInvestment({ ...bond, name: "A", currentValue: 1000 });
	// matured principal is still money you own
	await client.plan.addInvestment({
		...bond,
		name: "B",
		currentValue: 500.25,
		maturityDate: "2020-01-01",
	});
});

describe("networth.today", () => {
	test("adds up the holdings and saves nothing", async () => {
		const today = await client.networth.today();
		expect(today).toMatchObject({
			value: 1500.25,
			invested: 1500.25,
			cash: 0,
			cashAsOf: null,
		});
		expect((await client.networth.list()).points).toHaveLength(0);
	});

	test("is exactly what logToday then saves", async () => {
		const today = await client.networth.today();
		const logged = await client.networth.logToday();
		expect(logged).toEqual(today);
		const { points } = await client.networth.list();
		expect(points).toHaveLength(1);
		expect(points[0]).toMatchObject({ asOf: today.asOf, value: today.value });
	});
});

describe("the breakdown saved with a log", () => {
	test("groups holdings the way the plan does and adds up to the value", async () => {
		await client.plan.addInvestment({
			...bond,
			name: "C",
			group: "Bonds",
			currentValue: 200,
		});
		await client.plan.addInvestment({
			...bond,
			name: "D",
			group: "Bonds",
			currentValue: 300,
		});
		await client.networth.logToday();
		const point = (await client.networth.list()).points.at(-1);
		expect(point?.breakdown).toEqual([
			{ name: "A", kind: "holding", value: 1000 },
			{ name: "B", kind: "holding", value: 500.25 },
			{ name: "Bonds", kind: "holding", value: 500 },
		]);
		const sum = (point?.breakdown ?? []).reduce((t, p) => t + p.value, 0);
		expect(sum).toBeCloseTo(point?.value ?? 0, 2);
	});

	test("correcting the value by hand drops it, since it no longer adds up", async () => {
		const { asOf } = await client.networth.today();
		await client.networth.add({ asOf, value: 42 });
		const point = (await client.networth.list()).points.at(-1);
		expect(point).toMatchObject({ value: 42, source: "manual" });
		expect(point?.breakdown).toBeUndefined();
	});
});
