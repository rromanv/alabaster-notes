CREATE TABLE `devices` (
	`user_id` text NOT NULL,
	`id` text NOT NULL,
	`label` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`last_sync_at` integer,
	PRIMARY KEY(`user_id`, `id`),
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE restrict,
	CONSTRAINT "devices_label_check" CHECK(length("devices"."label") BETWEEN 1 AND 60)
);
--> statement-breakpoint
CREATE TABLE `entities` (
	`library_id` text NOT NULL,
	`entity_id` text NOT NULL,
	`entity_type` text NOT NULL,
	`revision` integer NOT NULL,
	`data` text NOT NULL,
	`changed_seq` integer NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`deleted_at` integer,
	PRIMARY KEY(`library_id`, `entity_id`),
	FOREIGN KEY (`library_id`) REFERENCES `libraries`(`id`) ON UPDATE no action ON DELETE restrict,
	CONSTRAINT "entities_type_check" CHECK("entities"."entity_type" IN ('song', 'arrangement', 'setlist', 'setlistEntry', 'tag', 'songTag')),
	CONSTRAINT "entities_revision_check" CHECK("entities"."revision" >= 1 AND "entities"."changed_seq" >= 1),
	CONSTRAINT "entities_data_check" CHECK(length(CAST("entities"."data" AS BLOB)) BETWEEN 2 AND 65536 AND json_valid("entities"."data") AND json_type("entities"."data") = 'object')
);
--> statement-breakpoint
CREATE TABLE `sync_changes` (
	`seq` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`library_id` text NOT NULL,
	`entity_type` text NOT NULL,
	`entity_id` text NOT NULL,
	`revision` integer NOT NULL,
	`change_type` text NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`library_id`) REFERENCES `libraries`(`id`) ON UPDATE no action ON DELETE restrict,
	CONSTRAINT "sync_changes_type_check" CHECK("sync_changes"."entity_type" IN ('song', 'arrangement', 'setlist', 'setlistEntry', 'tag', 'songTag')),
	CONSTRAINT "sync_changes_change_check" CHECK("sync_changes"."change_type" IN ('upsert', 'delete'))
);
--> statement-breakpoint
CREATE INDEX `sync_changes_library_seq_idx` ON `sync_changes` (`library_id`,`seq`);