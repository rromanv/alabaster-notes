PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_libraries` (
  `id` text PRIMARY KEY NOT NULL,
  `owner_user_id` text NOT NULL,
  `name` text NOT NULL,
  `created_at` integer NOT NULL,
  `updated_at` integer NOT NULL,
  `deleted_at` integer,
  `sort_order` integer DEFAULT 0 NOT NULL,
  FOREIGN KEY (`owner_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE restrict,
  CONSTRAINT "libraries_name_check" CHECK(length("name") BETWEEN 1 AND 120)
);
--> statement-breakpoint
INSERT INTO `__new_libraries`("id", "owner_user_id", "name", "created_at", "updated_at", "deleted_at") SELECT "id", "owner_user_id", "name", "created_at", "updated_at", "deleted_at" FROM `libraries`;--> statement-breakpoint
DROP TABLE `libraries`;--> statement-breakpoint
ALTER TABLE `__new_libraries` RENAME TO `libraries`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE INDEX `libraries_owner_deleted_idx` ON `libraries` (`owner_user_id`,`deleted_at`);
