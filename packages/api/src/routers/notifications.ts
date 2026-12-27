import { notificationLog, pushSubscriptions } from "@money/db";
import {
	istToday,
	KIND_SPECS,
	NOTIFICATION_KINDS,
	type NotificationKind,
	resolvePrefs,
} from "@money/shared/notifications";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { authedProcedure, protectedProcedure } from "../index";
import {
	KEY_ENABLED,
	KEY_PREFS,
	KEY_SEEN_AT,
	openReminders,
	readPrefs,
	unscheduled,
	writeSetting,
} from "../notifications/engine";
import { sendToUser } from "../notifications/push";
import { vapidKeys } from "../notifications/vapid";
import { listRecurring } from "./plan";

const subscriptionSchema = z.object({
	endpoint: z
		.url()
		.refine((u) => u.startsWith("https://"), "endpoint must be https"),
	keys: z.object({ p256dh: z.string().min(1), auth: z.string().min(1) }),
	label: z.string().max(100).optional(),
});

const kindSchema = z.enum(NOTIFICATION_KINDS);

export const notificationsRouter = {
	list: protectedProcedure
		.meta({
			mcp: {
				kind: "read",
				description:
					"The owner's open reminders (subscriptions about to charge or end, holdings maturing or with stale values, statement import overdue, card bills due and card fees coming up, and the yearly tax dates: advance tax in March, tax-free gains to use before 31 March, Form 121 in April, filing the return in July). Takes no input. Returns `{ enabled, items, newCount }`: `enabled` is whether push notifications are switched on, each item is `{ kind, key, lifecycle, title, detail?, amountLabel?, dueDate? (YYYY-MM-DD), url, isNew }`, and `newCount` the number not yet seen. Read-only.",
			},
		})
		.handler(async ({ context }) => {
			const state = await readPrefs(context.appDb);
			const { enabled } = state;
			const items = await openReminders(context.uid, istToday(), state);
			return {
				enabled,
				items,
				newCount: items.filter((i) => i.isNew).length,
			};
		}),

	dismiss: protectedProcedure
		.input(z.object({ key: z.string().min(1) }))
		.handler(async ({ context, input }) => {
			const open = await openReminders(context.uid, istToday());
			const r = open.find((i) => i.key === input.key);
			if (r?.lifecycle !== "date") return { ok: false };
			await context.appDb
				.update(notificationLog)
				.set({ dismissedAt: new Date() })
				.where(eq(notificationLog.key, input.key));
			return { ok: true };
		}),

	markSeen: protectedProcedure.handler(async ({ context }) => {
		await writeSetting(context.appDb, KEY_SEEN_AT, Date.now());
		return { ok: true as const };
	}),

	prefs: protectedProcedure.handler(async ({ context }) => {
		const { enabled, prefs } = await readPrefs(context.appDb);
		const resolved = resolvePrefs(prefs);
		const kinds = {} as Record<
			NotificationKind,
			{
				enabled: boolean;
				days: number;
				defaultDays: number | null;
				lifecycle: "date" | "fix";
				direction: "before" | "after";
				label: string;
				explain: string;
			}
		>;
		for (const k of NOTIFICATION_KINDS) {
			const s = KIND_SPECS[k];
			kinds[k] = {
				...resolved[k],
				defaultDays: s.defaultDays,
				lifecycle: s.lifecycle,
				direction: s.direction,
				label: s.label,
				explain: s.explain,
			};
		}
		return {
			enabled,
			kinds,
			unscheduled: unscheduled(await listRecurring(context.appDb), istToday()),
		};
	}),

	setPrefs: protectedProcedure
		.input(
			z.object({
				kind: kindSchema,
				enabled: z.boolean().optional(),
				days: z.int().min(0).max(365).nullable().optional(),
			}),
		)
		.handler(async ({ context, input }) => {
			const { prefs } = await readPrefs(context.appDb);
			const cur = { ...prefs[input.kind] };
			if (input.enabled !== undefined) cur.enabled = input.enabled;
			if (input.days !== undefined) cur.days = input.days;
			await writeSetting(context.appDb, KEY_PREFS, {
				...prefs,
				[input.kind]: cur,
			});
			return { ok: true as const };
		}),

	setEnabled: protectedProcedure
		.input(z.object({ enabled: z.boolean() }))
		.handler(async ({ context, input }) => {
			await writeSetting(context.appDb, KEY_ENABLED, input.enabled);
			return { ok: true as const };
		}),

	vapidPublicKey: protectedProcedure.handler(() => ({
		key: vapidKeys()?.publicKey ?? null,
	})),

	subscribe: protectedProcedure
		.input(subscriptionSchema)
		.handler(async ({ context, input }) => {
			const row = {
				endpoint: input.endpoint,
				p256dh: input.keys.p256dh,
				auth: input.keys.auth,
				label: input.label ?? null,
			};
			await context.appDb
				.insert(pushSubscriptions)
				.values(row)
				.onConflictDoUpdate({
					target: pushSubscriptions.endpoint,
					set: { p256dh: row.p256dh, auth: row.auth, label: row.label },
				});
			await writeSetting(context.appDb, KEY_ENABLED, true);
			return { ok: true as const };
		}),

	unsubscribe: protectedProcedure
		.input(z.object({ endpoint: z.string().min(1) }))
		.handler(async ({ context, input }) => {
			await context.appDb
				.delete(pushSubscriptions)
				.where(eq(pushSubscriptions.endpoint, input.endpoint));
			return { ok: true as const };
		}),

	devices: protectedProcedure.handler(async ({ context }) => {
		const rows = await context.appDb.select().from(pushSubscriptions);
		return rows.map((r) => ({
			endpoint: r.endpoint,
			label: r.label,
			lastSuccessAt: r.lastSuccessAt,
			lastError: r.lastError,
		}));
	}),

	test: protectedProcedure.handler(({ context }) =>
		sendToUser(context.uid, {
			title: "Notifications are working",
			body: "You'll get reminders here.",
			url: "/",
			tag: "test",
		}),
	),

	// authedProcedure: called by the service worker's pushsubscriptionchange, which can fire while the
	// PIN lock is engaged. It can only replace an existing row, never add a new device.
	resubscribe: authedProcedure
		.input(
			z.object({
				oldEndpoint: z.string().min(1),
				subscription: subscriptionSchema,
			}),
		)
		.handler(async ({ context, input }) => {
			const [old] = await context.appDb
				.select()
				.from(pushSubscriptions)
				.where(eq(pushSubscriptions.endpoint, input.oldEndpoint));
			if (!old) return { ok: false };
			const { endpoint, keys } = input.subscription;
			await context.appDb
				.delete(pushSubscriptions)
				.where(eq(pushSubscriptions.endpoint, input.oldEndpoint));
			await context.appDb
				.insert(pushSubscriptions)
				.values({
					endpoint,
					p256dh: keys.p256dh,
					auth: keys.auth,
					label: old.label,
				})
				.onConflictDoUpdate({
					target: pushSubscriptions.endpoint,
					set: { p256dh: keys.p256dh, auth: keys.auth, label: old.label },
				});
			return { ok: true };
		}),
};
