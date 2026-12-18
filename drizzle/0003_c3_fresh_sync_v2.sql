CREATE TABLE `sync_v2_control` (
	`library_id` text PRIMARY KEY NOT NULL,
	`epoch` text NOT NULL,
	`phase` text NOT NULL,
	`expires_at` integer NOT NULL,
	`writes_left` integer NOT NULL,
	`bytes_left` integer NOT NULL,
	`reads_left` integer NOT NULL,
	`requests_left` integer NOT NULL,
	`assertion` integer NOT NULL,
	FOREIGN KEY (`library_id`) REFERENCES `libraries`(`id`) ON UPDATE no action ON DELETE restrict,
	CONSTRAINT "sync_v2_phase" CHECK("sync_v2_control"."phase" IN ('sealed','ready','paused')),
	CONSTRAINT "sync_v2_budget" CHECK("sync_v2_control"."writes_left" BETWEEN 0 AND 50000 AND "sync_v2_control"."bytes_left" >= 0 AND "sync_v2_control"."reads_left" BETWEEN 0 AND 2500000 AND "sync_v2_control"."requests_left" BETWEEN 0 AND 50000),
	CONSTRAINT "sync_v2_assertion" CHECK("sync_v2_control"."assertion" = 1)
);
--> statement-breakpoint
CREATE TABLE `sync_v2_edges` (
	`library_id` text NOT NULL,
	`child` text NOT NULL,
	`parent` text NOT NULL,
	`role` text NOT NULL,
	PRIMARY KEY(`library_id`, `child`, `parent`),
	FOREIGN KEY (`library_id`) REFERENCES `libraries`(`id`) ON UPDATE no action ON DELETE restrict
);
--> statement-breakpoint
CREATE INDEX `sync_v2_children` ON `sync_v2_edges` (`library_id`,`parent`,`child`);--> statement-breakpoint
CREATE TABLE `sync_v2_heads` (
	`library_id` text PRIMARY KEY NOT NULL,
	`head` integer NOT NULL,
	`members` integer NOT NULL,
	`outcomes` integer NOT NULL,
	FOREIGN KEY (`library_id`) REFERENCES `libraries`(`id`) ON UPDATE no action ON DELETE restrict,
	CONSTRAINT "sync_v2_bounds" CHECK("sync_v2_heads"."head" >= "sync_v2_heads"."members" AND "sync_v2_heads"."members" >= 0 AND "sync_v2_heads"."outcomes" >= 0)
);
--> statement-breakpoint
CREATE TABLE `sync_v2_keys` (
	`library_id` text NOT NULL,
	`id` text NOT NULL,
	`type` text NOT NULL,
	`first_seq` integer NOT NULL,
	`latest` integer NOT NULL,
	`activity` integer NOT NULL,
	PRIMARY KEY(`library_id`, `id`),
	FOREIGN KEY (`library_id`) REFERENCES `libraries`(`id`) ON UPDATE no action ON DELETE restrict,
	CONSTRAINT "sync_v2_type" CHECK("sync_v2_keys"."type" IN ('song', 'arrangement', 'setlist', 'setlistEntry', 'tag', 'songTag')),
	CONSTRAINT "sync_v2_key_range" CHECK("sync_v2_keys"."first_seq" > 0 AND "sync_v2_keys"."latest" >= "sync_v2_keys"."first_seq")
);
--> statement-breakpoint
CREATE UNIQUE INDEX `sync_v2_first` ON `sync_v2_keys` (`library_id`,`first_seq`);--> statement-breakpoint
CREATE TABLE `sync_v2_ledger` (
	`library_id` text NOT NULL,
	`op_id` text NOT NULL,
	`user_id` text NOT NULL,
	`device_id` text NOT NULL,
	`epoch` text NOT NULL,
	`digest` text NOT NULL,
	`outcome` text NOT NULL,
	`created_at` integer NOT NULL,
	PRIMARY KEY(`library_id`, `op_id`),
	FOREIGN KEY (`library_id`) REFERENCES `libraries`(`id`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE restrict
);
--> statement-breakpoint
CREATE TABLE `sync_v2_versions` (
	`library_id` text NOT NULL,
	`seq` integer NOT NULL,
	`id` text NOT NULL,
	`first_seq` integer NOT NULL,
	`op_id` text NOT NULL,
	`ordinal` integer NOT NULL,
	`size` integer NOT NULL,
	`facts` text NOT NULL,
	`bytes` integer NOT NULL,
	`body` text,
	PRIMARY KEY(`library_id`, `seq`),
	FOREIGN KEY (`library_id`) REFERENCES `libraries`(`id`) ON UPDATE no action ON DELETE restrict,
	CONSTRAINT "sync_v2_size" CHECK("sync_v2_versions"."size" BETWEEN 1 AND 25 AND "sync_v2_versions"."ordinal" >= 0 AND "sync_v2_versions"."ordinal" < "sync_v2_versions"."size"),
	CONSTRAINT "sync_v2_bytes" CHECK("sync_v2_versions"."bytes" BETWEEN 0 AND 65536 AND "sync_v2_versions"."bytes" = coalesce(length(CAST("sync_v2_versions"."body" AS BLOB)),0))
);
--> statement-breakpoint
CREATE INDEX `sync_v2_history` ON `sync_v2_versions` (`library_id`,`id`,`seq`);