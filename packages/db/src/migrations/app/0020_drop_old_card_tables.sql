DROP TABLE `card_assignments`;--> statement-breakpoint
DROP TABLE `card_extras`;--> statement-breakpoint
DROP TABLE `card_reward_rules`;--> statement-breakpoint
DROP TABLE `card_spend_profile`;--> statement-breakpoint
ALTER TABLE `cards` DROP COLUMN `network`;--> statement-breakpoint
ALTER TABLE `cards` DROP COLUMN `issuer`;--> statement-breakpoint
ALTER TABLE `cards` DROP COLUMN `is_ltf`;--> statement-breakpoint
ALTER TABLE `cards` DROP COLUMN `fee_waiver_spend`;--> statement-breakpoint
ALTER TABLE `cards` DROP COLUMN `forex_markup`;--> statement-breakpoint
ALTER TABLE `cards` DROP COLUMN `vintage_year`;--> statement-breakpoint
ALTER TABLE `cards` DROP COLUMN `active`;--> statement-breakpoint
ALTER TABLE `cards` DROP COLUMN `variant`;--> statement-breakpoint
ALTER TABLE `cards` DROP COLUMN `status`;--> statement-breakpoint
ALTER TABLE `cards` DROP COLUMN `joining_fee`;--> statement-breakpoint
ALTER TABLE `cards` DROP COLUMN `fee_waiver_condition`;--> statement-breakpoint
ALTER TABLE `cards` DROP COLUMN `forex_markup_text`;--> statement-breakpoint
ALTER TABLE `cards` DROP COLUMN `last_updated`;--> statement-breakpoint
ALTER TABLE `cards` DROP COLUMN `terms_effective`;--> statement-breakpoint
ALTER TABLE `cards` DROP COLUMN `confidence`;--> statement-breakpoint
ALTER TABLE `cards` DROP COLUMN `in_wallet`;--> statement-breakpoint
ALTER TABLE `cards` DROP COLUMN `tier`;