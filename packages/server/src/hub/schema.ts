/**
 * Tables this fork adds.
 *
 * They have their own migrations (migrations/hub) with their own record of what
 * has run, so upstream can keep numbering its migrations without ever colliding
 * with these.
 */

import { index, integer, primaryKey, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import { artifacts, users } from '../db/schema.js';

/**
 * What each person has seen of each artifact: the version they last had open,
 * and when. No row means they have never opened it.
 */
export const artifactReads = sqliteTable(
  'artifact_reads',
  {
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    artifactId: text('artifact_id')
      .notNull()
      .references(() => artifacts.id, { onDelete: 'cascade' }),
    version: integer('version').notNull(),
    /** Comments written after this are new to them. */
    seenAt: text('seen_at').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.userId, table.artifactId] }),
    index('artifact_reads_artifact_idx').on(table.artifactId),
  ],
);
