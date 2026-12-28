-- The pantry and the shopping lists are only in Grotti now, so the ticks kept here go. A database
-- that is being created has no account yet, and starts without the things and the rooms that two
-- earlier migrations put there. `docs/grotti.md` has the why.
DROP TABLE `pantry_purchase`;--> statement-breakpoint
PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_meal_ingredient` (
	`id` text PRIMARY KEY NOT NULL,
	`meal_id` text NOT NULL,
	`pantry_item_id` text,
	`name` text,
	`unit` text,
	`amount` real,
	`created_at` text NOT NULL,
	CONSTRAINT `meal_ingredient_meal_fk` FOREIGN KEY (`meal_id`) REFERENCES `meal`(`id`) ON DELETE CASCADE,
	CONSTRAINT `meal_ingredient_pantry_item_fk` FOREIGN KEY (`pantry_item_id`) REFERENCES `pantry_item`(`id`),
	CONSTRAINT "meal_ingredient_picked_or_written_check" CHECK(("pantry_item_id" is null) <> ("name" is null)),
	CONSTRAINT "meal_ingredient_written_check" CHECK("name" is null or (length(trim("name")) > 0 and length(trim(coalesce("unit", ''))) > 0)),
	CONSTRAINT "meal_ingredient_unit_check" CHECK("unit" is null or length(trim("unit")) > 0),
	CONSTRAINT "meal_ingredient_amount_check" CHECK("amount" is null or "amount" >= 0)
);
--> statement-breakpoint
INSERT INTO `__new_meal_ingredient` (`id`, `meal_id`, `pantry_item_id`, `name`, `unit`, `amount`, `created_at`)
SELECT `id`, `meal_id`, `pantry_item_id`, `name`, `unit`, `amount`, `created_at` FROM `meal_ingredient` ORDER BY `rowid`;
--> statement-breakpoint
DROP TABLE `meal_ingredient`;--> statement-breakpoint
ALTER TABLE `__new_meal_ingredient` RENAME TO `meal_ingredient`;--> statement-breakpoint
CREATE INDEX `meal_ingredient_meal_idx` ON `meal_ingredient` (`meal_id`);--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
DELETE FROM `pantry_item_place` WHERE NOT EXISTS (SELECT 1 FROM `account`);--> statement-breakpoint
DELETE FROM `pantry_item_allergy` WHERE NOT EXISTS (SELECT 1 FROM `account`);--> statement-breakpoint
DELETE FROM `pantry_item` WHERE NOT EXISTS (SELECT 1 FROM `account`);--> statement-breakpoint
DELETE FROM `pantry_place` WHERE NOT EXISTS (SELECT 1 FROM `account`);
