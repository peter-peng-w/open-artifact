/** What I have not read yet, across everything I can open. */

import { inArray } from 'drizzle-orm';
import type { Context, Hono } from 'hono';
import { isExpired } from '@open-artifact/shared';
import type { AppContext, AppEnv } from '../http/app.js';
import { requireUser, currentUser, callerOf } from '../http/session.js';
import { readJsonObject } from '../http/body.js';
import { canAccess, requireAccess } from '../artifacts/access.js';
import { artifacts as artifactsTable } from '../db/schema.js';
import { nowIso } from '../time.js';
import { ApiError } from '../errors.js';
import { ReadService } from './reads.js';

const BODY_CAP = 4 * 1024;

interface Reachable {
  id: string;
  slug: string;
  ownerId: string;
  type: string;
  title: string;
  version: number;
  updatedAt: string;
}

export function registerReadRoutes(app: Hono<AppEnv>, context: AppContext): void {
  const { artifacts, sharing, folders, folderSharing } = context;
  const reads = new ReadService(context.database.db);

  /** Mine, what was shared with me, and what is in folders shared with me. */
  function reachable(c: Context<AppEnv>): { list: Reachable[]; folderOf: Map<string, string> } {
    const user = currentUser(c);
    const caller = callerOf(c);
    const workspaceId = caller.workspace?.id;
    const found = new Map<string, Reachable>();
    const folderOf = new Map<string, string>();

    for (const artifact of artifacts.listOwnedBy(user.id, workspaceId)) found.set(artifact.id, artifact);
    for (const artifact of sharing.sharedWith(user, workspaceId)) {
      if (!isExpired(artifact.expiresAt, nowIso())) found.set(artifact.id, { ...artifact, version: artifact.currentVersion });
    }

    const shared = folderSharing.sharedWith(user, workspaceId);
    const sharedNames = new Map(shared.folders.map((folder) => [folder.id, folder.name]));
    const elsewhere = shared.items.filter((item) => !found.has(item.artifactId)).map((item) => item.artifactId);
    for (let from = 0; from < elsewhere.length; from += 400) {
      for (const row of context.database.db
        .select()
        .from(artifactsTable)
        .where(inArray(artifactsTable.id, elsewhere.slice(from, from + 400)))
        .all()) {
        if (isExpired(row.expiresAt, nowIso()) || !canAccess(caller, sharing.accessFactsFor(row), 'view')) continue;
        found.set(row.id, { ...row, version: row.currentVersion });
      }
    }

    // Their own filing first: it is the folder they know it by.
    for (const item of shared.items) folderOf.set(item.artifactId, sharedNames.get(item.folderId) ?? '');
    const mine = folders.list(user.id, workspaceId);
    const names = new Map(mine.folders.map((folder) => [folder.id, folder.name]));
    for (const item of mine.items) folderOf.set(item.artifactId, names.get(item.folderId) ?? '');

    return { list: [...found.values()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)), folderOf };
  }

  app.get('/api/unread', requireUser, (c) => {
    const user = currentUser(c);
    const { list, folderOf } = reachable(c);
    const unread = reads.unreadAmong(user.id, list);
    return c.json({
      artifacts: list
        .filter((artifact) => unread.has(artifact.id))
        .map((artifact) => {
          const owner = artifact.ownerId === user.id ? null : context.auth.findUserById(artifact.ownerId);
          return {
            id: artifact.id,
            slug: artifact.slug,
            type: artifact.type,
            title: artifact.title,
            version: artifact.version,
            updatedAt: artifact.updatedAt,
            ownerName: owner ? (owner.displayName ?? owner.email) : null,
            folderName: folderOf.get(artifact.id) || null,
            unread: unread.get(artifact.id)!,
          };
        }),
    });
  });

  /** I have this version open. Sent by the browser, never by an agent. */
  app.put('/api/artifacts/:id/seen', requireUser, async (c) => {
    const artifact = artifacts.get(c.req.param('id'));
    requireAccess(callerOf(c), sharing.accessFactsFor(artifact), 'view');
    const { version } = await readJsonObject(c.req.raw, BODY_CAP);
    if (!Number.isInteger(version) || (version as number) < 1) {
      throw new ApiError('validation_failed', 'version must be the version number you have open.');
    }
    const userId = currentUser(c).id;
    // What was new about it, so the page can open on the comments that were.
    const before = reads.unreadAmong(userId, [artifact]).get(artifact.id) ?? { isNew: false, updated: false, comments: 0 };
    reads.markSeen(userId, [{ id: artifact.id, version: Math.min(version as number, artifact.version) }]);
    return c.json({ before });
  });

  /** Everything I can open counts as read from here on. */
  app.post('/api/unread/clear', requireUser, (c) => {
    reads.markSeen(currentUser(c).id, reachable(c).list);
    return c.body(null, 204);
  });
}
