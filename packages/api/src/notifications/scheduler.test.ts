import { beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.SKIP_ENV_VALIDATION = "1";
process.env.DATA_DIR = mkdtempSync(join(tmpdir(), "money-sched-"));
process.env.BETTER_AUTH_URL = "http://localhost:3000";
process.env.BETTER_AUTH_SECRET = "test-secret-test-secret-test-secret-0123";

const { provisionUserApp, runControlMigrations } = await import(
	"@money/db/migrate"
);
const { controlDbPath } = await import("@money/analytics");
const {
	investments,
	installMeta,
	notificationLog,
	pushSubscriptions,
	settings,
} = await import("@money/db");
const { istToday } = await import("@money/shared/notifications");
const { appDbFor, controlDb } = await import("../db");
const { dataDir } = await import("../paths");
const { buildPayloads, runDailyPush, shouldCatchUp, KEY_LAST_RUN } =
	await import("./scheduler");
const { KEY_ENABLED } = await import("./engine");

const NOW = new Date("2026-12-04T03:30:00Z");
const DAY2 = new Date("2026-12-05T03:30:00Z");
const UID = "sched-u";
type Sender = import("./push").Sender;

const ok: Sender = async () => ({ ok: true });
const calls: string[] = [];
const recording: Sender = async (_s, p) => {
	calls.push(p.tag);
	return { ok: true };
};
const failing: Sender = async () => ({ ok: false, status: 500, error: "boom" });

const r = (n: number, extra = {}) => ({
	kind: "subscription_due" as const,
	key: `k${n}`,
	lifecycle: "date" as const,
	title: `T${n}`,
	detail: "tomorrow",
	amountLabel: "₹100",
	url: "/plan",
	...extra,
});

async function clearRun() {
	await controlDb().delete(installMeta);
}
async function setEnabled(v: boolean) {
	await appDbFor(UID)
		.insert(settings)
		.values({ key: KEY_ENABLED, value: v })
		.onConflictDoUpdate({ target: settings.key, set: { value: v } });
}

beforeAll(async () => {
	await runControlMigrations(`file:${controlDbPath(dataDir())}`);
	await provisionUserApp(UID);
	await appDbFor(UID).insert(pushSubscriptions).values({
		endpoint: "https://push.example/1",
		p256dh: "p",
		auth: "a",
	});
	// stale equity holding -> one open reminder
	await appDbFor(UID)
		.insert(investments)
		.values({
			name: "Fund",
			type: "equity",
			incomeClass: "growth",
			valuationSource: "manual",
			currentValue: 1000,
			updatedAt: new Date(NOW.getTime() - 60 * 86_400_000),
		});
});

beforeEach(async () => {
	calls.length = 0;
	await clearRun();
	await setEnabled(true);
	await appDbFor(UID).update(notificationLog).set({ pushedAt: null });
});

describe("buildPayloads", () => {
	test("3 reminders -> one each, tag=key", () => {
		const p = buildPayloads([r(1), r(2), r(3)], false);
		expect(p).toHaveLength(3);
		expect(p[0]).toEqual({
			title: "T1",
			body: "₹100 · tomorrow",
			url: "/plan",
			tag: "k1",
		});
	});
	test("4 reminders -> one summary", () => {
		expect(buildPayloads([r(1), r(2), r(3), r(4)], false)).toEqual([
			{
				title: "4 reminders",
				body: "Open money to see them",
				url: "/?notifications=1",
				tag: "summary",
			},
		]);
	});
	test("hidesAmounts strips amountLabel", () => {
		expect(buildPayloads([r(1)], true)[0]?.body).toBe("tomorrow");
	});
});

describe("shouldCatchUp", () => {
	test("after 09:00 IST with no run today", () => {
		expect(shouldCatchUp(NOW, null)).toBe(true);
		expect(shouldCatchUp(NOW, "2026-12-03")).toBe(true);
	});
	test("already ran today, or before 09:00 IST", () => {
		expect(shouldCatchUp(NOW, istToday(NOW))).toBe(false);
		expect(shouldCatchUp(new Date("2026-12-04T03:00:00Z"), null)).toBe(false);
	});
});

describe("runDailyPush", () => {
	test("pushes the open reminder and records last_run", async () => {
		const res = await runDailyPush({ now: NOW, send: recording, uids: [UID] });
		expect(res).toEqual({ ran: true, users: 1, pushed: 1 });
		expect(calls).toHaveLength(1);
		const [row] = await controlDb().select().from(installMeta);
		expect(row?.key).toBe(KEY_LAST_RUN);
		expect(row?.value).toBe(istToday(NOW));
	});

	test("second run same IST day sends nothing", async () => {
		await runDailyPush({ now: NOW, send: recording, uids: [UID] });
		calls.length = 0;
		const again = await runDailyPush({
			now: NOW,
			send: recording,
			uids: [UID],
		});
		expect(again).toEqual({ ran: false, users: 0, pushed: 0 });
		expect(calls).toHaveLength(0);
	});

	test("a key pushed once is not pushed again next day", async () => {
		await runDailyPush({ now: NOW, send: ok, uids: [UID] });
		const next = await runDailyPush({
			now: DAY2,
			send: recording,
			uids: [UID],
		});
		expect(next.pushed).toBe(0);
		expect(calls).toHaveLength(0);
	});

	test("all-fail leaves pushed_at null, next day retries", async () => {
		const first = await runDailyPush({ now: NOW, send: failing, uids: [UID] });
		expect(first.pushed).toBe(0);
		const logs = await appDbFor(UID).select().from(notificationLog);
		expect(logs.length).toBeGreaterThan(0);
		expect(logs.every((l) => l.pushedAt === null)).toBe(true);
		const retry = await runDailyPush({
			now: DAY2,
			send: recording,
			uids: [UID],
		});
		expect(retry.pushed).toBe(1);
		expect(calls).toHaveLength(1);
	});

	test("user with enabled=false gets nothing", async () => {
		await setEnabled(false);
		const res = await runDailyPush({ now: NOW, send: recording, uids: [UID] });
		expect(res).toEqual({ ran: true, users: 1, pushed: 0 });
		expect(calls).toHaveLength(0);
	});

	test("one user throwing does not stop the next", async () => {
		const res = await runDailyPush({
			now: NOW,
			send: recording,
			uids: ["does-not-exist", UID],
		});
		expect(res.pushed).toBe(1);
		expect(calls).toHaveLength(1);
		const { existsSync } = await import("node:fs");
		const { userAppDbPath } = await import("@money/analytics");
		expect(existsSync(userAppDbPath(dataDir(), "does-not-exist"))).toBe(false);
	});
});
