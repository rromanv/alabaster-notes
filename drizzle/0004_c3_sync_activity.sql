CREATE TABLE `sync_v2_activity` (
	`library_id` text NOT NULL,
	`song_id` text NOT NULL,
	`seq` integer NOT NULL,
	`edited_at` integer NOT NULL,
	PRIMARY KEY(`library_id`, `song_id`, `seq`),
	FOREIGN KEY (`library_id`) REFERENCES `libraries`(`id`) ON UPDATE no action ON DELETE restrict,
	CONSTRAINT "sync_v2_activity_range" CHECK("sync_v2_activity"."seq" > 0 AND "sync_v2_activity"."edited_at" >= 0)
);
