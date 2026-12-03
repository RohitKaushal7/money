CREATE TABLE `notification_log` (
	`key` text PRIMARY KEY NOT NULL,
	`kind` text NOT NULL,
	`first_seen_at` integer NOT NULL,
	`pushed_at` integer,
	`dismissed_at` integer,
	`last_open_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `push_subscriptions` (
	`endpoint` text PRIMARY KEY NOT NULL,
	`p256dh` text NOT NULL,
	`auth` text NOT NULL,
	`label` text,
	`last_success_at` integer,
	`last_error` text,
	`created_at` integer DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)) NOT NULL,
	`updated_at` integer DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)) NOT NULL
);
--> statement-breakpoint
ALTER TABLE `recurring_expenses` ADD `remind` integer DEFAULT true NOT NULL;