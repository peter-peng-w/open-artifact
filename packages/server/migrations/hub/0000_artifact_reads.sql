CREATE TABLE `artifact_reads` (
	`user_id` text NOT NULL,
	`artifact_id` text NOT NULL,
	`version` integer NOT NULL,
	`seen_at` text NOT NULL,
	PRIMARY KEY(`user_id`, `artifact_id`),
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`artifact_id`) REFERENCES `artifacts`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `artifact_reads_artifact_idx` ON `artifact_reads` (`artifact_id`);
