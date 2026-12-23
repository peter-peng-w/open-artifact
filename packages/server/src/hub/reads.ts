/**
 * What is unread, per person.
 *
 * Three things make an artifact unread: it was never opened, it has a newer
 * version than the one last opened, or somebody else commented since. An
 * owner's own artifacts count like anybody's: an agent publishes in its
 * person's name, and a page it wrote overnight is exactly what that person has
 * not read yet. Their own comments never count.
 *
 * Opening an artifact in the browser is what marks it seen. Reading it through
 * the API or the command line does not, because that is the agent reading.
 */

import { and, eq, gt, inArray, isNull, ne, or, sql } from 'drizzle-orm';
import type { Db } from '../db/index.js';
import { artifactVersions, commentThreads, comments, notifications } from '../db/schema.js';
import { nowIso } from '../time.js';
import { artifactReads } from './schema.js';

export interface UnreadState {
  /** Never opened. */
  isNew: boolean;
  /** Opened before, and published again since. */
  updated: boolean;
  /** Comments by other people since it was last opened. */
  comments: number;
}

/** SQLite takes a limited number of values in one statement. */
const BATCH = 400;

export class ReadService {
  constructor(private readonly db: Db) {}

  /** The unread ones among these, by id. What is not in the map has been read. */
  unreadAmong(userId: string, artifacts: { id: string; version: number }[]): Map<string, UnreadState> {
    const seen = new Map<string, { version: number }>();
    const fresh = new Map<string, number>();

    for (let from = 0; from < artifacts.length; from += BATCH) {
      const ids = artifacts.slice(from, from + BATCH).map((artifact) => artifact.id);
      for (const row of this.db
        .select()
        .from(artifactReads)
        .where(and(eq(artifactReads.userId, userId), inArray(artifactReads.artifactId, ids)))
        .all()) {
        seen.set(row.artifactId, row);
      }
      for (const row of this.db
        .select({ artifactId: commentThreads.artifactId, count: sql<number>`count(*)` })
        .from(comments)
        .innerJoin(commentThreads, eq(comments.threadId, commentThreads.id))
        .leftJoin(artifactReads, and(eq(artifactReads.artifactId, commentThreads.artifactId), eq(artifactReads.userId, userId)))
        .where(
          and(
            inArray(commentThreads.artifactId, ids),
            isNull(comments.deletedAt),
            or(isNull(comments.authorId), ne(comments.authorId, userId)),
            or(isNull(artifactReads.seenAt), gt(comments.createdAt, artifactReads.seenAt)),
          ),
        )
        .groupBy(commentThreads.artifactId)
        .all()) {
        fresh.set(row.artifactId, row.count);
      }
    }

    const unread = new Map<string, UnreadState>();
    for (const { id, version } of artifacts) {
      const last = seen.get(id);
      const state = {
        isNew: last === undefined,
        updated: last !== undefined && last.version < version && !this.wroteAllSince(userId, id, last.version),
        comments: fresh.get(id) ?? 0,
      };
      if (state.isNew || state.updated || state.comments > 0) unread.set(id, state);
    }
    return unread;
  }

  /**
   * Whether every version since is this person's own typing. A doc records a
   * version once it goes quiet, which is after its writer has left it.
   */
  private wroteAllSince(userId: string, artifactId: string, version: number): boolean {
    return this.db
      .select({ reason: artifactVersions.reason, by: artifactVersions.createdByUserId })
      .from(artifactVersions)
      .where(and(eq(artifactVersions.artifactId, artifactId), gt(artifactVersions.version, version)))
      .all()
      .every((row) => row.reason === 'idle' && row.by === userId);
  }

  /**
   * They had these versions open just now. A version never goes backwards.
   *
   * What the bell says about them is read too, or the same comment would have
   * to be dismissed twice. A request for access still waits for its answer.
   */
  markSeen(userId: string, artifacts: { id: string; version: number }[]): void {
    const seenAt = nowIso();
    this.db.transaction((tx) => {
      for (const { id, version } of artifacts) {
        tx.update(notifications)
          .set({ readAt: seenAt })
          .where(
            and(
              eq(notifications.userId, userId),
              eq(notifications.artifactId, id),
              eq(notifications.held, 0),
              ne(notifications.type, 'access-request'),
              isNull(notifications.readAt),
            ),
          )
          .run();
        tx.insert(artifactReads)
          .values({ userId, artifactId: id, version, seenAt })
          .onConflictDoUpdate({
            target: [artifactReads.userId, artifactReads.artifactId],
            set: { version: sql`max(${artifactReads.version}, excluded.version)`, seenAt },
          })
          .run();
      }
    });
  }
}
