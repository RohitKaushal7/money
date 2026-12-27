CREATE TABLE `people` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`name` text NOT NULL,
	`pan` text,
	`relation` text NOT NULL,
	`birth_year` integer,
	`created_at` integer DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)) NOT NULL,
	`updated_at` integer DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)) NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `people_name_unique` ON `people` (`name`);--> statement-breakpoint
CREATE UNIQUE INDEX `people_pan_unique` ON `people` (`pan`);--> statement-breakpoint
ALTER TABLE `investments` ADD `owner_id` integer;--> statement-breakpoint
ALTER TABLE `investments` ADD `tax_free` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `investments` ADD `counts_in_plan` integer DEFAULT true NOT NULL;