import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { timestamps } from "./_helpers";

/** Web Push subscriptions — one row per browser/device the user enabled notifications on. */
export const pushSubscriptions = sqliteTable("push_subscriptions", {
	endpoint: text("endpoint").primaryKey(),
	p256dh: text("p256dh").notNull(),
	auth: text("auth").notNull(),
	/** device label, free text */
	label: text("label"),
	lastSuccessAt: integer("last_success_at", { mode: "timestamp_ms" }),
	lastError: text("last_error"),
	...timestamps,
});

/** One row per reminder key: when it was first seen, pushed, dismissed, and last still open. */
export const notificationLog = sqliteTable("notification_log", {
	key: text("key").primaryKey(),
	kind: text("kind").notNull(),
	firstSeenAt: integer("first_seen_at", { mode: "timestamp_ms" }).notNull(),
	pushedAt: integer("pushed_at", { mode: "timestamp_ms" }),
	dismissedAt: integer("dismissed_at", { mode: "timestamp_ms" }),
	lastOpenAt: integer("last_open_at", { mode: "timestamp_ms" }).notNull(),
});
