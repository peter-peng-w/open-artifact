/**
 * What this person has not read yet, shared across the signed-in app.
 *
 * The home page lists it, and the sidebar marks it, so it lives above both. It
 * is asked for again whenever the answer may have moved: on every new screen,
 * when the tab comes back to the front, and once a minute while it is there.
 */

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { endpoints, type UnreadArtifact, type UnreadState } from './api.js';
import { useRouter } from './router.jsx';

const EVERY = 60_000;

export interface UnreadApi {
  /** Newest change first. */
  list: UnreadArtifact[];
  stateOf: (id: string) => UnreadState | null;
  /** How many of these are unread. */
  countIn: (ids: Iterable<string>) => number;
  /** Says they have this version open. Answers what was unread about it until now. */
  markSeen: (id: string, version: number) => Promise<UnreadState | null>;
  markAllSeen: () => Promise<void>;
}

const UnreadContext = createContext<UnreadApi | null>(null);

export function useUnread(): UnreadApi {
  const unread = useContext(UnreadContext);
  if (!unread) throw new Error('useUnread was called outside an UnreadProvider');
  return unread;
}

export function UnreadProvider({ children }: { children: React.ReactNode }) {
  const { path } = useRouter();
  const [list, setList] = useState<UnreadArtifact[]>([]);

  // An answer asked for before something was marked read would bring it back,
  // so only the newest question's answer counts.
  const asked = useRef(0);

  const refresh = useCallback(() => {
    const question = (asked.current += 1);
    endpoints
      .unread()
      .then((answer) => {
        if (asked.current === question) setList(answer.artifacts);
      })
      // Being a minute behind is better than losing the marks to a dropped request.
      .catch(() => undefined);
  }, []);

  useEffect(refresh, [refresh, path]);

  useEffect(() => {
    const whenVisible = () => {
      if (document.visibilityState === 'visible') refresh();
    };
    const timer = window.setInterval(whenVisible, EVERY);
    window.addEventListener('focus', whenVisible);
    document.addEventListener('visibilitychange', whenVisible);
    window.addEventListener('oa:artifacts-changed', refresh);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', whenVisible);
      document.removeEventListener('visibilitychange', whenVisible);
      window.removeEventListener('oa:artifacts-changed', refresh);
    };
  }, [refresh]);

  const markSeen = useCallback(
    async (id: string, version: number) => {
      asked.current += 1;
      setList((before) => before.filter((artifact) => artifact.id !== id));
      try {
        return (await endpoints.markSeen(id, version)).before;
      } catch {
        return null;
      } finally {
        refresh();
      }
    },
    [refresh],
  );

  const markAllSeen = useCallback(async () => {
    asked.current += 1;
    setList([]);
    try {
      await endpoints.markAllSeen();
    } finally {
      refresh();
    }
  }, [refresh]);

  const value = useMemo<UnreadApi>(() => {
    const byId = new Map(list.map((artifact) => [artifact.id, artifact.unread]));
    return {
      list,
      stateOf: (id) => byId.get(id) ?? null,
      countIn: (ids) => {
        let count = 0;
        for (const id of ids) if (byId.has(id)) count += 1;
        return count;
      },
      markSeen,
      markAllSeen,
    };
  }, [list, markSeen, markAllSeen]);

  return <UnreadContext.Provider value={value}>{children}</UnreadContext.Provider>;
}

/** The mark beside a title. */
export function UnreadDot({ id }: { id: string }) {
  if (!useUnread().stateOf(id)) return null;
  return (
    <span className="grid size-3 shrink-0 place-items-center" title="Unread">
      <span aria-hidden="true" className="size-[7px] rounded-full bg-accent" />
      <span className="sr-only">Unread</span>
    </span>
  );
}

/** How many are unread behind a row: a folder, or the home page. */
export function UnreadCount({ count }: { count: number }) {
  if (count === 0) return null;
  return (
    <span className="shrink-0 rounded-full bg-accent px-1.5 text-[10.5px] font-semibold leading-[16px] tabular-nums text-white">
      {count}
      <span className="sr-only"> unread</span>
    </span>
  );
}
