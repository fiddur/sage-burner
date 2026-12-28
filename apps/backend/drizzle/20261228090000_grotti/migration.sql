-- Grotti keeps the pantry and the shopping lists once an organiser has connected it. What is
-- here stays, as the copy the meals, hearts and allergies point at. `docs/grotti.md` has the why.
ALTER TABLE `pantry_item` ADD COLUMN `need_more_list_id` text;--> statement-breakpoint
ALTER TABLE `pantry_item` ADD COLUMN `need_more_item_id` text;--> statement-breakpoint
ALTER TABLE `pantry_item` ADD COLUMN `grotti_thing_id` text;--> statement-breakpoint
ALTER TABLE `pantry_item` ADD COLUMN `grotti_seq` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `pantry_item` ADD COLUMN `counts` text DEFAULT '[]' NOT NULL;--> statement-breakpoint
ALTER TABLE `pantry_item` ADD COLUMN `counted_by_said` text;--> statement-breakpoint
ALTER TABLE `pantry_item` ADD COLUMN `unchecked` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
DROP INDEX `pantry_item_name_idx`;--> statement-breakpoint
CREATE UNIQUE INDEX `pantry_item_name_idx` ON `pantry_item` (lower(trim("name"))) WHERE "grotti_thing_id" is null;--> statement-breakpoint
CREATE UNIQUE INDEX `pantry_item_grotti_thing_idx` ON `pantry_item` (`grotti_thing_id`) WHERE "grotti_thing_id" is not null;--> statement-breakpoint
ALTER TABLE `pantry_place` ADD COLUMN `grotti_place_id` text;--> statement-breakpoint
DROP INDEX `pantry_place_name_idx`;--> statement-breakpoint
CREATE UNIQUE INDEX `pantry_place_name_idx` ON `pantry_place` (lower(trim("name"))) WHERE "grotti_place_id" is null;--> statement-breakpoint
CREATE UNIQUE INDEX `pantry_place_grotti_place_idx` ON `pantry_place` (`grotti_place_id`) WHERE "grotti_place_id" is not null;--> statement-breakpoint
CREATE TABLE `grotti_setting` (
	`id` text PRIMARY KEY NOT NULL,
	`address` text NOT NULL,
	`client_id` text NOT NULL,
	`connection_id` text NOT NULL,
	`access_token` text NOT NULL,
	`refresh_token` text NOT NULL,
	`expires_at` text NOT NULL,
	`household_id` text,
	`household_name` text,
	`connected_by` text,
	`connected_at` text NOT NULL,
	`seen` integer DEFAULT 0 NOT NULL,
	`highest_seen` integer DEFAULT 0 NOT NULL,
	`moved_at` text,
	`move_problem` text,
	`read_at` text,
	`trouble` text,
	CONSTRAINT `grotti_setting_connected_by_fk` FOREIGN KEY (`connected_by`) REFERENCES `account`(`id`) ON DELETE SET NULL,
	CONSTRAINT "grotti_setting_singleton_check" CHECK("id" = 'installation'),
	CONSTRAINT "grotti_setting_address_check" CHECK("address" glob 'http*://*'),
	CONSTRAINT "grotti_setting_moved_check" CHECK("moved_at" is null or "household_id" is not null),
	CONSTRAINT "grotti_setting_trouble_check" CHECK("trouble" is null or "trouble" in ('stopped', 'unreachable'))
);
--> statement-breakpoint
CREATE TABLE `grotti_app` (
	`address` text PRIMARY KEY NOT NULL,
	`client_id` text NOT NULL,
	`redirect_uri` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `grotti_state` (
	`state` text PRIMARY KEY NOT NULL,
	`nonce` text NOT NULL,
	`verifier` text NOT NULL,
	`address` text NOT NULL,
	`client_id` text NOT NULL,
	`redirect_uri` text NOT NULL,
	`account_id` text NOT NULL,
	`created_at` text NOT NULL,
	CONSTRAINT `grotti_state_account_fk` FOREIGN KEY (`account_id`) REFERENCES `account`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE `grotti_list` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`items` text DEFAULT '[]' NOT NULL,
	`read_at` text,
	`seen` integer DEFAULT 0 NOT NULL,
	`sent_hash` text,
	`refused` integer DEFAULT 0 NOT NULL,
	`gone_at` text
);
--> statement-breakpoint
CREATE TABLE `event_shopping` (
	`event_id` text PRIMARY KEY NOT NULL,
	`list_id` text,
	`buying_for` integer,
	CONSTRAINT `event_shopping_event_fk` FOREIGN KEY (`event_id`) REFERENCES `event`(`id`) ON DELETE CASCADE,
	CONSTRAINT `event_shopping_list_fk` FOREIGN KEY (`list_id`) REFERENCES `grotti_list`(`id`) ON DELETE SET NULL,
	CONSTRAINT "event_shopping_buying_for_check" CHECK("buying_for" is null or "buying_for" >= 1)
);
--> statement-breakpoint
CREATE INDEX `event_shopping_list_idx` ON `event_shopping` (`list_id`);
