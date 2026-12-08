CREATE TABLE `applied_operations` (
	`library_id` text NOT NULL,
	`op_id` text NOT NULL,
	`entity_type` text NOT NULL,
	`entity_id` text NOT NULL,
	`revision` integer NOT NULL,
	`seq` integer NOT NULL,
	`deleted_at` integer,
	`created_at` integer NOT NULL,
	PRIMARY KEY(`library_id`, `op_id`),
	FOREIGN KEY (`library_id`) REFERENCES `libraries`(`id`) ON UPDATE no action ON DELETE restrict,
	CONSTRAINT "applied_operations_type_check" CHECK("applied_operations"."entity_type" IN ('song', 'arrangement', 'setlist', 'setlistEntry', 'tag', 'songTag')),
	CONSTRAINT "applied_operations_rev_seq_check" CHECK("applied_operations"."revision" >= 0 AND "applied_operations"."seq" >= 0)
);
--> statement-breakpoint
CREATE INDEX `applied_operations_library_created_idx` ON `applied_operations` (`library_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `library_sync_state` (
	`library_id` text PRIMARY KEY NOT NULL,
	`head_seq` integer DEFAULT 0 NOT NULL,
	`min_cursor` integer DEFAULT 0 NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`library_id`) REFERENCES `libraries`(`id`) ON UPDATE no action ON DELETE restrict,
	CONSTRAINT "library_sync_state_bounds_check" CHECK("library_sync_state"."head_seq" >= 0 AND "library_sync_state"."min_cursor" >= 0 AND "library_sync_state"."min_cursor" <= "library_sync_state"."head_seq")
);
--> statement-breakpoint
ALTER TABLE `sync_changes` ADD `op_id` text;--> statement-breakpoint
CREATE UNIQUE INDEX `sync_changes_library_op_unique` ON `sync_changes` (`library_id`,`op_id`);--> statement-breakpoint
CREATE INDEX `entities_library_changed_seq_idx` ON `entities` (`library_id`,`changed_seq`);