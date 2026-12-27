CREATE TABLE `tax_files` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`person_id` integer,
	`kind` text NOT NULL,
	`fy` text NOT NULL,
	`reported_to` text,
	`file_date` text,
	`summary` text NOT NULL,
	`created_at` integer DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)) NOT NULL,
	`updated_at` integer DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)) NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `tax_files_person_idx` ON `tax_files` (`person_id`,`kind`,`fy`) WHERE "tax_files"."person_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX `tax_files_owner_idx` ON `tax_files` (`kind`,`fy`) WHERE "tax_files"."person_id" is null;--> statement-breakpoint
CREATE TABLE `tax_lines` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`file_id` integer NOT NULL,
	`source` text NOT NULL,
	`category` text,
	`label` text,
	`payer` text NOT NULL,
	`payer_id` text,
	`amount` real NOT NULL,
	`tds` real NOT NULL,
	`date` text,
	`for_fy` text,
	FOREIGN KEY (`file_id`) REFERENCES `tax_files`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `tax_lines_file_idx` ON `tax_lines` (`file_id`);--> statement-breakpoint
CREATE TABLE `tax_payers` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`person_id` integer,
	`payer` text NOT NULL,
	`names` text NOT NULL,
	`tans` text NOT NULL,
	`holding_ids` text DEFAULT '[]' NOT NULL,
	`ignored` text,
	`none` integer DEFAULT false NOT NULL,
	`created_at` integer DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)) NOT NULL,
	`updated_at` integer DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)) NOT NULL
);
