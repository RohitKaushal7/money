import { existsSync } from "node:fs";
import { userAppDbPath } from "@money/analytics";
import {
	installMeta,
	notificationLog,
	pushSubscriptions,
	user,
} from "@money/db";
import {
	istToday,
	nextRunAt,
	type Reminder,
} from "@money/shared/notifications";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { appDbFor, controlDb } from "../db";
import { hasPin } from "../lock";
import { dataDir } from "../paths";
import { openReminders, readPrefs } from "./engine";
import {
	type PushPayload,
	type Sender,
	sendToUser,
	webPushSender,
} from "./push";

const msg = (e: unknown): string =>
	e instanceof Error ? e.message : String(e);

export const KEY_LAST_RUN = "notifications.last_run";
const MAX_INDIVIDUAL = 3;
const CATCH_UP_DELAY_MS = 30_000;
/** 09:00 IST, in minutes since IST midnight. */
const RUN_MINUTE = 9 * 60;
const IST_OFFSET_MS = 330 * 60_000;

/** One push per reminder up to 3; beyond that a single summary. Amounts are dropped when the user has a PIN. */
export function buildPayloads(
	newOnes: Reminder[],
	hidesAmounts: boolean,
): PushPayload[] {
	if (newOnes.length > MAX_INDIVIDUAL) {
		return [
			{
				title: `${newOnes.length} reminders`,
				body: "Open money to see them",
				url: "/?notifications=1",
				tag: "summary",
			},
		];
	}
	return newOnes.map((r) => ({
		title: r.title,
		body: [hidesAmounts ? undefined : r.amountLabel, r.detail]
			.filter(Boolean)
			.join(" · "),
		url: r.url,
		tag: r.key,
	}));
}

/** True when it is past 09:00 IST and today's run has not happened (a restart/redeploy must not double-push). */
export function shouldCatchUp(now: Date, lastRun: string | null): boolean {
	const istMinutes = Math.floor(
		((((now.getTime() + IST_OFFSET_MS) % 86_400_000) + 86_400_000) %
			86_400_000) /
			60_000,
	);
	return istMinutes >= RUN_MINUTE && lastRun !== istToday(now);
}

async function readLastRun(): Promise<string | null> {
	const [row] = await controlDb()
		.select()
		.from(installMeta)
		.where(eq(installMeta.key, KEY_LAST_RUN));
	return row?.value ?? null;
}

async function writeLastRun(value: string): Promise<void> {
	await controlDb()
		.insert(installMeta)
		.values({ key: KEY_LAST_RUN, value })
		.onConflictDoUpdate({ target: installMeta.key, set: { value } });
}

/** Returns the number of reminder keys marked pushed for this user. */
async function pushForUser(
	uid: string,
	now: Date,
	send: Sender,
): Promise<number> {
	// appDbFor would silently create an empty app.db for a deleted user; refuse instead.
	if (!existsSync(userAppDbPath(dataDir(), uid))) {
		throw new Error("no app.db for user");
	}
	const db = appDbFor(uid);
	const { enabled } = await readPrefs(db);
	if (!enabled) return 0;
	const subs = await db.select().from(pushSubscriptions);
	if (subs.length === 0) return 0;

	const open = await openReminders(uid, istToday(now));
	if (open.length === 0) return 0;
	const logs = await db
		.select()
		.from(notificationLog)
		.where(
			and(
				inArray(
					notificationLog.key,
					open.map((r) => r.key),
				),
				isNull(notificationLog.pushedAt),
				isNull(notificationLog.dismissedAt),
			),
		);
	const fresh = new Set(logs.map((l) => l.key));
	const newOnes = open.filter((r) => fresh.has(r.key));
	if (newOnes.length === 0) return 0;

	const payloads = buildPayloads(newOnes, await hasPin(uid));
	const isSummary = payloads.length === 1 && payloads[0]?.tag === "summary";
	// A key is marked pushed only when the payload that carries it reached a device; a failed one retries tomorrow.
	const markKeys: string[] = [];
	for (const p of payloads) {
		if ((await sendToUser(uid, p, send)).delivered > 0) {
			if (isSummary) markKeys.push(...newOnes.map((r) => r.key));
			else markKeys.push(p.tag);
		}
	}
	if (markKeys.length === 0) return 0;
	await db
		.update(notificationLog)
		.set({ pushedAt: now })
		.where(inArray(notificationLog.key, markKeys));
	return markKeys.length;
}

type RunResult = { ran: boolean; users: number; pushed: number };
type RunOpts = {
	now?: Date;
	send?: Sender;
	uids?: string[];
	listUids?: () => Promise<string[]>;
};

let inFlight: Promise<RunResult> | null = null;

/** Overlapping calls (catch-up timer + 09:00 timer) coalesce onto one run. */
export function runDailyPush(opts: RunOpts = {}): Promise<RunResult> {
	if (inFlight) return inFlight;
	const p = runOnce(opts).finally(() => {
		inFlight = null;
	});
	inFlight = p;
	return p;
}

async function runOnce(opts: RunOpts): Promise<RunResult> {
	const now = opts.now ?? new Date();
	const send = opts.send ?? webPushSender;
	const today = istToday(now);
	if ((await readLastRun()) === today)
		return { ran: false, users: 0, pushed: 0 };

	const uids =
		opts.uids ??
		(await (
			opts.listUids ??
			(async () =>
				(await controlDb().select({ id: user.id }).from(user)).map((u) => u.id))
		)());
	let pushed = 0;
	for (const uid of uids) {
		try {
			pushed += await pushForUser(uid, now, send);
		} catch (e) {
			console.error(`[notifications] user ${uid}: ${msg(e)}`);
		}
	}
	await writeLastRun(today);
	console.log(
		`[notifications] daily run ${today}: ${uids.length} users, ${pushed} reminders pushed`,
	);
	return { ran: true, users: uids.length, pushed };
}

let started = false;

function schedule(ms: number, fn: () => Promise<void>): void {
	const t = setTimeout(() => {
		void fn();
	}, ms);
	(t as { unref?: () => void }).unref?.();
}

export function startNotificationScheduler(): void {
	if (started) return;
	started = true;
	try {
		const tick = async () => {
			try {
				await runDailyPush();
			} catch (e) {
				console.error(`[notifications] run failed: ${msg(e)}`);
			}
			armNext();
		};
		const armNext = () => {
			const now = new Date();
			const next = nextRunAt(now);
			schedule(next.getTime() - now.getTime(), tick);
			console.log(`[notifications] next run ${next.toISOString()}`);
		};
		const now = new Date();
		readLastRun()
			.then((last) => {
				if (shouldCatchUp(now, last)) {
					schedule(CATCH_UP_DELAY_MS, async () => {
						try {
							await runDailyPush();
						} catch (e) {
							console.error(`[notifications] catch-up failed: ${msg(e)}`);
						}
					});
				}
			})
			.catch((e) =>
				console.error(`[notifications] last-run read failed: ${msg(e)}`),
			);
		armNext();
	} catch (e) {
		console.error(`[notifications] scheduler failed to start: ${msg(e)}`);
	}
}
