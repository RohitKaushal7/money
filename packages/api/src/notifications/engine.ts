import {
	type AppDb,
	investments,
	investmentValuationsManual,
	notificationLog,
	settings,
} from "@money/db";
import type { RecurringExpense } from "@money/shared";
import {
	computeReminders,
	hasScheduledReminder,
	istToday,
	type KindPrefs,
	type Reminder,
	type ReminderCard,
	type ReminderInputs,
} from "@money/shared/notifications";
import { eq, inArray, lt } from "drizzle-orm";
import { analyticsReady, withReader } from "../analytics";
import { type CardView, loadCards } from "../cards-view";
import { appDbFor, controlDb } from "../db";
import { toInvestment } from "../holdings";
import { listPeople } from "../routers/people";
import { listRecurring } from "../routers/plan";
import { loadReminderTax } from "./tax";

export const KEY_ENABLED = "notifications.enabled";
export const KEY_PREFS = "notifications.prefs";
export const KEY_SEEN_AT = "notifications.seen_at";

const PRUNE_AFTER_MS = 90 * 86_400_000;

async function readSetting(appDb: AppDb, key: string): Promise<unknown> {
	const [row] = await appDb
		.select()
		.from(settings)
		.where(eq(settings.key, key));
	return row?.value;
}

export async function writeSetting(
	appDb: AppDb,
	key: string,
	value: unknown,
): Promise<void> {
	await appDb
		.insert(settings)
		.values({ key, value })
		.onConflictDoUpdate({ target: settings.key, set: { value } });
}

export async function readPrefs(
	appDb: AppDb,
): Promise<{ enabled: boolean; prefs: KindPrefs; seenAt: number }> {
	const [enabled, prefs, seenAt] = await Promise.all([
		readSetting(appDb, KEY_ENABLED),
		readSetting(appDb, KEY_PREFS),
		readSetting(appDb, KEY_SEEN_AT),
	]);
	return {
		enabled: enabled === true,
		prefs:
			prefs && typeof prefs === "object" && !Array.isArray(prefs)
				? (prefs as KindPrefs)
				: {},
		seenAt: typeof seenAt === "number" ? seenAt : 0,
	};
}

/** What a card has to remind about: its bill unless it goes unused, and a fee that is known, dated and not muted. */
function toReminderCard(c: CardView): ReminderCard {
	const { amount, renewsOn, muted } = c.fee;
	return {
		id: c.id,
		name: c.name,
		billDue: c.usage === "unused" && !c.inUse ? undefined : c.dates.nextDue,
		fee:
			amount && renewsOn && !muted
				? { amount, renewsOn, waiver: c.feeWaiver }
				: undefined,
	};
}

export async function gatherInputs(
	uid: string,
	today: string,
): Promise<ReminderInputs> {
	const appDb = appDbFor(uid);
	const [recurring, invRows, valuations, people, { cards }, tax] =
		await Promise.all([
			listRecurring(appDb),
			appDb.select().from(investments),
			appDb.select().from(investmentValuationsManual),
			listPeople(appDb),
			loadCards(appDb, controlDb(), today),
			loadReminderTax({ appDb, controlDb: controlDb(), uid }, today),
		]);
	const nameOf = new Map(people.map((p) => [p.id, p.name]));
	const newestValued = new Map<string, string>();
	for (const v of valuations) {
		const id = String(v.investmentId);
		const cur = newestValued.get(id);
		if (!cur || v.asOf > cur) newestValued.set(id, v.asOf);
	}
	const invs = invRows.map((r) => {
		const inv = toInvestment(r);
		const touched = istToday(new Date(r.updatedAt));
		const val = newestValued.get(inv.id);
		return {
			...inv,
			ownerName: inv.ownerId ? nameOf.get(inv.ownerId) : undefined,
			lastValuedOn: val && val > touched ? val : touched,
		};
	});

	let newestTxnDate: string | null = null;
	if (analyticsReady(uid)) {
		try {
			const rows = await withReader(uid, (reader) =>
				reader.query<{ d: string | null }>(
					"SELECT CAST(max(txn_date) AS VARCHAR) AS d FROM transactions",
				),
			);
			newestTxnDate = rows[0]?.d ?? null;
		} catch (e) {
			// A locked, corrupt or half-built analytics file must not take plan reminders down with it.
			console.warn(
				`[notifications] analytics read failed for ${uid}: ${e instanceof Error ? e.message : String(e)}`,
			);
		}
	}
	return {
		today,
		recurring,
		investments: invs,
		newestTxnDate,
		cards: cards.filter((c) => !c.closedOn).map(toReminderCard),
		tax,
	};
}

/**
 * The reminders open right now. Date-kind reminders the owner dismissed are dropped (fix-kinds cannot be
 * dismissed — they close by fixing the data). Records every open key in notification_log and prunes keys
 * not open for 90 days.
 */
export async function openReminders(
	uid: string,
	today: string,
	state?: { prefs: KindPrefs; seenAt: number },
): Promise<(Reminder & { isNew: boolean })[]> {
	const appDb = appDbFor(uid);
	const [{ prefs, seenAt }, inputs] = await Promise.all([
		state ?? readPrefs(appDb),
		gatherInputs(uid, today),
	]);
	const all = computeReminders(inputs, prefs);
	const now = new Date();

	const logged = all.length
		? await appDb
				.select()
				.from(notificationLog)
				.where(
					inArray(
						notificationLog.key,
						all.map((r) => r.key),
					),
				)
		: [];
	const byKey = new Map(logged.map((l) => [l.key, l]));

	for (const r of all) {
		if (byKey.has(r.key)) {
			await appDb
				.update(notificationLog)
				.set({ lastOpenAt: now })
				.where(eq(notificationLog.key, r.key));
		} else {
			const row = {
				key: r.key,
				kind: r.kind,
				// strictly after seen_at, so a reminder first seen in the same ms as markSeen still reads as new
				firstSeenAt: new Date(Math.max(now.getTime(), seenAt + 1)),
				pushedAt: null,
				dismissedAt: null,
				lastOpenAt: now,
			};
			await appDb.insert(notificationLog).values(row).onConflictDoNothing();
			byKey.set(r.key, row);
		}
	}
	await appDb
		.delete(notificationLog)
		.where(
			lt(notificationLog.lastOpenAt, new Date(now.getTime() - PRUNE_AFTER_MS)),
		);

	return all
		.filter((r) => !(r.lifecycle === "date" && byKey.get(r.key)?.dismissedAt))
		.map((r) => ({
			...r,
			isNew: (byKey.get(r.key)?.firstSeenAt.getTime() ?? 0) > seenAt,
		}));
}

/** Active, not-muted, paid expenses that can never remind because they have no start date. */
export function unscheduled(
	recurring: RecurringExpense[],
	today: string = istToday(),
): { id: string; name: string }[] {
	return recurring
		.filter(
			(e) =>
				e.active !== false &&
				e.remind !== false &&
				e.amount > 0 &&
				!e.startDate &&
				!e.endDate &&
				!hasScheduledReminder(e, today),
		)
		.map((e) => ({ id: e.id, name: e.name }));
}
