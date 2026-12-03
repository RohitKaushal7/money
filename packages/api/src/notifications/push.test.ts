import { beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Context } from "../context";

process.env.SKIP_ENV_VALIDATION = "1";
const DIR = mkdtempSync(join(tmpdir(), "money-push-"));
process.env.DATA_DIR = DIR;
process.env.BETTER_AUTH_URL = "http://localhost:3000";
process.env.BETTER_AUTH_SECRET = "test-secret-test-secret-test-secret-0123";

const { createRouterClient } = await import("@orpc/server");
const { provisionUserApp } = await import("@money/db/migrate");
const { pushSubscriptions } = await import("@money/db");
const { sql } = await import("drizzle-orm");
const { appRouter } = await import("../routers/index");
const { controlDb, appDbFor } = await import("../db");
const { sendToUser } = await import("./push");
const { vapidKeys, resetVapidCacheForTests } = await import("./vapid");

const UID = "push-u";
const client = createRouterClient(appRouter, {
	context: {
		session: { user: { id: UID } },
		controlDb: controlDb(),
		unlockToken: null,
		via: undefined,
		batchId: undefined,
	} as unknown as Context,
});
const payload = { title: "t", body: "b", url: "/", tag: "x" };
const sub = (n: string) => ({
	endpoint: `https://push.example/${n}`,
	keys: { p256dh: "p", auth: "a" },
});

beforeAll(async () => {
	await provisionUserApp(UID);
});

async function reset() {
	await appDbFor(UID).delete(pushSubscriptions);
}
const rows = () => appDbFor(UID).select().from(pushSubscriptions);

describe("sendToUser bookkeeping", () => {
	test("a DB write failing after a successful send still counts as delivered", async () => {
		await reset();
		await client.notifications.subscribe(sub("dbfail"));
		const r = await sendToUser(UID, payload, async () => {
			await appDbFor(UID).run(
				sql`ALTER TABLE push_subscriptions RENAME TO ps_x`,
			);
			return { ok: true };
		});
		await appDbFor(UID).run(sql`ALTER TABLE ps_x RENAME TO push_subscriptions`);
		expect(r).toEqual({ delivered: 1, failed: 0 });
	});
});

describe("sendToUser", () => {
	test("no subscriptions -> 0/0", async () => {
		await reset();
		expect(await sendToUser(UID, payload, async () => ({ ok: true }))).toEqual({
			delivered: 0,
			failed: 0,
		});
	});

	test("ok updates lastSuccessAt", async () => {
		await reset();
		await client.notifications.subscribe(sub("a"));
		const r = await sendToUser(UID, payload, async () => ({ ok: true }));
		expect(r).toEqual({ delivered: 1, failed: 0 });
		const [row] = await rows();
		expect(row?.lastSuccessAt).toBeInstanceOf(Date);
		expect(row?.lastError).toBeNull();
	});

	test("410 deletes subscription", async () => {
		await reset();
		await client.notifications.subscribe(sub("gone"));
		const r = await sendToUser(UID, payload, async () => ({
			ok: false,
			status: 410,
			error: "gone",
		}));
		expect(r).toEqual({ delivered: 0, failed: 1 });
		expect(await rows()).toHaveLength(0);
	});

	test("500 keeps row and records lastError; thrown sender counts as failure", async () => {
		await reset();
		await client.notifications.subscribe(sub("b"));
		await client.notifications.subscribe(sub("c"));
		const r = await sendToUser(UID, payload, async (s) => {
			if (s.endpoint.endsWith("/c")) throw new Error("boom");
			return { ok: false, status: 500, error: "server" };
		});
		expect(r).toEqual({ delivered: 0, failed: 2 });
		const all = await rows();
		expect(all).toHaveLength(2);
		expect(all.find((x) => x.endpoint.endsWith("/b"))?.lastError).toBe(
			"server",
		);
		expect(all.find((x) => x.endpoint.endsWith("/c"))?.lastError).toBe("boom");
	});
});

describe("subscription API", () => {
	test("subscribe upserts by endpoint, enables notifications, rejects http", async () => {
		await reset();
		await client.notifications.subscribe(sub("u"));
		await client.notifications.subscribe({ ...sub("u"), label: "Phone" });
		const all = await rows();
		expect(all).toHaveLength(1);
		expect(all[0]?.label).toBe("Phone");
		expect((await client.notifications.prefs()).enabled).toBe(true);
		await expect(
			client.notifications.subscribe({
				endpoint: "http://insecure.example/x",
				keys: { p256dh: "p", auth: "a" },
			}),
		).rejects.toThrow();
		const devs = await client.notifications.devices();
		expect(devs.map((d) => d.label)).toEqual(["Phone"]);
		await client.notifications.unsubscribe({ endpoint: sub("u").endpoint });
		expect(await rows()).toHaveLength(0);
	});

	test("resubscribe with unknown oldEndpoint -> ok:false, no insert", async () => {
		await reset();
		const r = await client.notifications.resubscribe({
			oldEndpoint: "https://push.example/nope",
			subscription: sub("new"),
		});
		expect(r).toEqual({ ok: false });
		expect(await rows()).toHaveLength(0);
	});

	test("resubscribe replaces the matching row", async () => {
		await reset();
		await client.notifications.subscribe({ ...sub("old"), label: "Laptop" });
		const r = await client.notifications.resubscribe({
			oldEndpoint: sub("old").endpoint,
			subscription: sub("new"),
		});
		expect(r).toEqual({ ok: true });
		const all = await rows();
		expect(all.map((x) => x.endpoint)).toEqual([sub("new").endpoint]);
		expect(all[0]?.label).toBe("Laptop");
	});

	test("vapidPublicKey and test() with no devices", async () => {
		await reset();
		expect((await client.notifications.vapidPublicKey()).key).toBeTruthy();
		expect(await client.notifications.test()).toEqual({
			delivered: 0,
			failed: 0,
		});
	});
});

describe("vapidKeys", () => {
	test("generates once then reuses the file (mode 600)", () => {
		resetVapidCacheForTests();
		const a = vapidKeys();
		resetVapidCacheForTests();
		const b = vapidKeys();
		expect(a).not.toBeNull();
		expect(b?.publicKey).toBe(a?.publicKey ?? "");
		expect(b?.subject).toBe("mailto:admin@localhost");
		expect(statSync(join(DIR, "vapid.json")).mode & 0o777).toBe(0o600);
	});
});
