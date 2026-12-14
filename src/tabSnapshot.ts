import { getActiveSpaceId } from './storage';
import type { FantabGroup, StoredStateV8 } from './types';

/**
 * Loose-tab snapshot.
 *
 * Everything fantab knows about an unpinned tab — its space, custom title and
 * folder — is keyed by Chrome's tab id, and a browser restart hands every
 * restored tab a new id (and every window a new window id). Home pins survive
 * that because they're re-bound by url; loose tabs had nothing to re-bind from.
 *
 * The snapshot is that missing record: a url-keyed copy of each loose tab's
 * bindings, kept current while the browser runs. After a restart the restored
 * tabs are matched back to snapshot entries by url and their bindings re-applied
 * (see {@link restoreTabsFromSnapshot}).
 *
 * A window that closes takes its tabs with it, and often comes back: quitting
 * closes every window first, macOS keeps Chrome running with none open, and a
 * closed window can be reopened from history. So a closed window's entries are
 * retired into {@link TabSnapshot.closedWindows} rather than dropped, and are
 * matched the same way when a window reappears.
 */
export const TAB_SNAPSHOT_KEY = 'fantab_tab_snapshot';
export const TAB_SNAPSHOT_VERSION = 1;

export interface SnapshotTab {
  tabId: number;
  windowId: number;
  index: number;
  url: string;
  /**
   * Page title, kept only in the in-session copy (it feeds the recently-closed
   * list). Stripped from the persisted copy so title churn doesn't rewrite it.
   */
  title?: string;
  spaceId: string;
  alias: string | null;
  /** Unpinned folder the tab belongs to, or null when loose. */
  groupId: string | null;
  /**
   * Match priority within a restore, lowest first; set by
   * {@link restorableSnapshot}, never stored. Tabs that were open at the last
   * capture outrank those of windows closed earlier, so a long-gone window
   * can't take a restored tab from the entry that really describes it.
   */
  tier?: number;
}

/** An unpinned folder, recorded so it can be re-created if it was pruned. */
export interface SnapshotGroup {
  id: string;
  spaceId: string;
  title: string;
  collapsed: boolean;
  order: number;
  createdAt: number;
}

/** The loose tabs of a window that closed, kept in case it is reopened. */
export interface ClosedWindowSnapshot {
  windowId: number;
  closedAt: number;
  tabs: SnapshotTab[];
  groups: SnapshotGroup[];
  activeSpaceId: string | null;
  /** `${windowId}:${spaceId}` -> last active tab id, for this window. */
  lastActiveTabBySpace: Record<string, number>;
}

export interface TabSnapshot {
  version: typeof TAB_SNAPSHOT_VERSION;
  tabs: SnapshotTab[];
  groups: SnapshotGroup[];
  /** Active space of each live window, keyed by window id. */
  activeSpaceByWindowId: Record<string, string>;
  /** `${windowId}:${spaceId}` -> last active tab id, for live windows only. */
  lastActiveTabBySpace: Record<string, number>;
  /** Recently closed windows, newest first. */
  closedWindows: ClosedWindowSnapshot[];
}

/** How many closed windows stay restorable. */
export const CLOSED_WINDOW_LIMIT = 3;

export function createEmptySnapshot(): TabSnapshot {
  return {
    version: TAB_SNAPSHOT_VERSION,
    tabs: [],
    groups: [],
    activeSpaceByWindowId: {},
    lastActiveTabBySpace: {},
    closedWindows: [],
  };
}

/**
 * Bookkeeping for a restore that runs over several passes while Chrome is still
 * bringing tabs back. A snapshot entry is matched once and keeps its tab, so
 * later passes only pick up tabs that hadn't been restored yet.
 */
export interface RestoreProgress {
  /** Snapshot tab id -> the live tab id it was matched to. */
  mapped: Record<string, number>;
  /** Snapshot window id -> the live window id its tabs turned up in. */
  windows: Record<string, number>;
  /**
   * Until this time (ms since epoch) every pass re-applies the bindings of all
   * matched tabs, not just new matches. State writes aren't transactional, so a
   * reconcile that read the state just before a restore pass saved can write
   * its stale copy back over it; re-applying for a moment after the last match
   * heals that. Kept short so it can't fight a change the user makes later.
   */
  healUntil: number;
}

export const EMPTY_RESTORE_PROGRESS: RestoreProgress = {
  mapped: {},
  windows: {},
  healUntil: 0,
};

/** How long after the latest match passes keep re-applying bindings. */
export const RESTORE_HEAL_MS = 2000;

interface BuildTabSnapshotInput {
  state: StoredStateV8;
  tabs: chrome.tabs.Tab[];
  /** Extension placeholder page URL; matching tabs are left out. */
  blankUrl?: string;
}

type LiveTab = chrome.tabs.Tab & { id: number; windowId: number };

function tabUrl(tab: chrome.tabs.Tab): string {
  return tab.url ?? tab.pendingUrl ?? '';
}

function isLiveTab(tab: chrome.tabs.Tab): tab is LiveTab {
  return typeof tab.id === 'number' && typeof tab.windowId === 'number';
}

function homePinTabIds(state: StoredStateV8): Set<number> {
  return new Set(
    state.spaces.flatMap((space) =>
      space.homePins.flatMap((pin) =>
        pin.instances.map((instance) => instance.tabId),
      ),
    ),
  );
}

function byWindowThenIndex(
  a: { windowId: number; index: number },
  b: { windowId: number; index: number },
): number {
  return a.windowId - b.windowId || a.index - b.index;
}

export function isTabSnapshot(value: unknown): value is TabSnapshot {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Partial<TabSnapshot>;
  return (
    candidate.version === TAB_SNAPSHOT_VERSION &&
    Array.isArray(candidate.tabs) &&
    Array.isArray(candidate.groups) &&
    Array.isArray(candidate.closedWindows) &&
    !!candidate.activeSpaceByWindowId &&
    typeof candidate.activeSpaceByWindowId === 'object' &&
    !!candidate.lastActiveTabBySpace &&
    typeof candidate.lastActiveTabBySpace === 'object'
  );
}

/**
 * Capture every loose tab's bindings. Home-pin tabs are left out (they re-bind
 * through the pin itself), as are placeholder and url-less tabs. Output is
 * sorted so equal inputs serialize identically, letting callers skip redundant
 * writes with a string compare. `closedWindows` starts empty; carry it over
 * from the previous snapshot with {@link retireClosedWindows}.
 */
export function buildTabSnapshot({
  state,
  tabs,
  blankUrl,
}: BuildTabSnapshotInput): TabSnapshot {
  const pinTabIds = homePinTabIds(state);
  const spaceIds = new Set(state.spaces.map((space) => space.id));
  const liveWindowIds = new Set<number>();
  const snapshotTabs: SnapshotTab[] = [];

  for (const tab of tabs) {
    if (!isLiveTab(tab)) continue;
    liveWindowIds.add(tab.windowId);

    const url = tabUrl(tab);
    if (!url || (blankUrl && url.startsWith(blankUrl))) continue;
    if (pinTabIds.has(tab.id)) continue;

    const spaceId = state.tabSpaces[String(tab.id)];
    if (!spaceId || !spaceIds.has(spaceId)) continue;

    snapshotTabs.push({
      tabId: tab.id,
      windowId: tab.windowId,
      index: tab.index ?? 0,
      url,
      title: tab.title ?? '',
      spaceId,
      alias: state.tabAliases[String(tab.id)] ?? null,
      groupId: state.tabGroupMembership?.[String(tab.id)] ?? null,
    });
  }

  snapshotTabs.sort(byWindowThenIndex);

  const referencedGroupIds = new Set(
    snapshotTabs
      .map((tab) => tab.groupId)
      .filter((groupId): groupId is string => groupId !== null),
  );
  const groups: SnapshotGroup[] = state.spaces
    .flatMap((space) =>
      (space.groups ?? [])
        .filter((group) => !group.pinned && referencedGroupIds.has(group.id))
        .map((group) => ({
          id: group.id,
          spaceId: space.id,
          title: group.title,
          collapsed: !!group.collapsed,
          order: group.order,
          createdAt: group.createdAt,
        })),
    )
    .sort((a, b) => a.id.localeCompare(b.id));

  const sortedWindowIds = [...liveWindowIds].sort((a, b) => a - b);
  const activeSpaceByWindowId: Record<string, string> = {};
  for (const windowId of sortedWindowIds) {
    activeSpaceByWindowId[String(windowId)] = getActiveSpaceId(state, windowId);
  }

  const lastActiveTabBySpace: Record<string, number> = {};
  for (const key of Object.keys(state.lastActiveTabBySpace).sort()) {
    const windowId = Number(key.slice(0, key.indexOf(':')));
    if (liveWindowIds.has(windowId)) {
      lastActiveTabBySpace[key] = state.lastActiveTabBySpace[key];
    }
  }

  return {
    version: TAB_SNAPSHOT_VERSION,
    tabs: snapshotTabs,
    groups,
    activeSpaceByWindowId,
    lastActiveTabBySpace,
    closedWindows: [],
  };
}

/**
 * Bring a snapshot in line with the tabs that are live now, without learning
 * about any new ones: entries of a window that no longer exists move to
 * `closedWindows`, and entries of tabs closed on their own are dropped. Tabs
 * that appeared since `previous` was captured are deliberately left out, so a
 * restore can tell them apart from the tabs it already knows.
 */
export function retireClosedWindows(
  previous: TabSnapshot,
  liveTabs: chrome.tabs.Tab[],
  now = Date.now(),
  limit = CLOSED_WINDOW_LIMIT,
): TabSnapshot {
  const live = liveTabs.filter(isLiveTab);
  const liveTabIds = new Set(live.map((tab) => tab.id));
  const liveWindowIds = new Set(live.map((tab) => tab.windowId));

  const tabs: SnapshotTab[] = [];
  const goneByWindowId = new Map<number, SnapshotTab[]>();
  for (const entry of previous.tabs) {
    if (liveTabIds.has(entry.tabId)) {
      tabs.push(entry);
    } else if (!liveWindowIds.has(entry.windowId)) {
      const list = goneByWindowId.get(entry.windowId) ?? [];
      list.push(entry);
      goneByWindowId.set(entry.windowId, list);
    }
  }

  const newlyClosed: ClosedWindowSnapshot[] = [...goneByWindowId].map(
    ([windowId, windowTabs]) => {
      const groupIds = new Set(windowTabs.map((tab) => tab.groupId));
      const prefix = `${windowId}:`;
      return {
        windowId,
        closedAt: now,
        tabs: windowTabs,
        groups: previous.groups.filter((group) => groupIds.has(group.id)),
        activeSpaceId: previous.activeSpaceByWindowId[String(windowId)] ?? null,
        lastActiveTabBySpace: Object.fromEntries(
          Object.entries(previous.lastActiveTabBySpace).filter(([key]) =>
            key.startsWith(prefix),
          ),
        ),
      };
    },
  );

  const closedWindows = [...newlyClosed, ...previous.closedWindows]
    .sort((a, b) => b.closedAt - a.closedAt || a.windowId - b.windowId)
    .slice(0, limit);

  return { ...previous, tabs, closedWindows };
}

/**
 * The entries a restore should try to match, as a flat snapshot.
 *
 * - `all` (a new browser session): everything — the tabs open at the last
 *   capture first, then closed windows from newest to oldest.
 * - `closed-windows` (a window reappeared mid-session): only closed windows;
 *   the snapshot's own tabs are still live under their ids.
 */
export function restorableSnapshot(
  snapshot: TabSnapshot,
  mode: 'all' | 'closed-windows',
): TabSnapshot {
  const tabs: SnapshotTab[] =
    mode === 'all' ? snapshot.tabs.map((tab) => ({ ...tab, tier: 0 })) : [];
  const groupsById = new Map(
    (mode === 'all' ? snapshot.groups : []).map((group) => [group.id, group]),
  );
  const activeSpaceByWindowId =
    mode === 'all' ? { ...snapshot.activeSpaceByWindowId } : {};
  const lastActiveTabBySpace =
    mode === 'all' ? { ...snapshot.lastActiveTabBySpace } : {};

  [...snapshot.closedWindows]
    .sort((a, b) => b.closedAt - a.closedAt || a.windowId - b.windowId)
    .forEach((closed, position) => {
      tabs.push(...closed.tabs.map((tab) => ({ ...tab, tier: position + 1 })));
      for (const group of closed.groups) {
        if (!groupsById.has(group.id)) groupsById.set(group.id, group);
      }
      if (closed.activeSpaceId) {
        activeSpaceByWindowId[String(closed.windowId)] ??= closed.activeSpaceId;
      }
      for (const [key, tabId] of Object.entries(closed.lastActiveTabBySpace)) {
        lastActiveTabBySpace[key] ??= tabId;
      }
    });

  return {
    version: TAB_SNAPSHOT_VERSION,
    tabs,
    groups: [...groupsById.values()],
    activeSpaceByWindowId,
    lastActiveTabBySpace,
    closedWindows: [],
  };
}

/**
 * Drop the closed-window entries a restore matched (the tabs are live again,
 * under new ids), and any closed window left with none.
 */
export function dropRestoredClosedTabs(
  snapshot: TabSnapshot,
  mapped: Record<string, number>,
): TabSnapshot {
  return {
    ...snapshot,
    closedWindows: snapshot.closedWindows
      .map((closed) => ({
        ...closed,
        tabs: closed.tabs.filter((tab) => !(String(tab.tabId) in mapped)),
      }))
      .filter((closed) => closed.tabs.length > 0),
  };
}

function withoutTitle({ title: _title, ...tab }: SnapshotTab): SnapshotTab {
  return tab;
}

/** The copy written to disk: identical, minus the volatile page titles. */
export function toPersistedSnapshot(snapshot: TabSnapshot): TabSnapshot {
  return {
    ...snapshot,
    tabs: snapshot.tabs.map(withoutTitle),
    closedWindows: snapshot.closedWindows.map((closed) => ({
      ...closed,
      tabs: closed.tabs.map(withoutTitle),
    })),
  };
}

export interface RestoreResult {
  state: StoredStateV8;
  progress: RestoreProgress;
  /** Snapshot tabs still waiting for a live tab to match. */
  pending: number;
}

interface RestoreOptions {
  /** Extension placeholder page URL; matching tabs are never claimed. */
  blankUrl?: string;
  /** Live tabs that are already accounted for and must not be claimed. */
  excludeTabIds?: ReadonlySet<number>;
  now?: number;
}

/**
 * Re-apply snapshot bindings to tabs Chrome restored under new ids.
 *
 * An entry whose tab id is still live at the same url is already bound (the
 * extension was reloaded, not the browser) and is only marked consumed. Every
 * other entry is matched to an unclaimed live tab with the same url, preferring
 * the window its old neighbours landed in and then its old strip position, and
 * gets its space, custom title and folder back. Each old window's active space
 * is carried over to the window its tabs turned up in.
 *
 * Safe to call repeatedly while tabs are still appearing: matched entries keep
 * their tab (see {@link RestoreProgress}). Returns the same state reference
 * when a pass changes nothing.
 */
export function restoreTabsFromSnapshot(
  state: StoredStateV8,
  snapshot: TabSnapshot,
  liveTabs: chrome.tabs.Tab[],
  progress: RestoreProgress = EMPTY_RESTORE_PROGRESS,
  { blankUrl, excludeTabIds, now = Date.now() }: RestoreOptions = {},
): RestoreResult {
  const live = liveTabs.filter(isLiveTab);
  const liveById = new Map(live.map((tab) => [tab.id, tab]));
  const pinTabIds = homePinTabIds(state);
  const spaceIds = new Set(state.spaces.map((space) => space.id));
  const snapshotGroupById = new Map(
    snapshot.groups.map((group) => [group.id, group]),
  );

  const mapped = { ...progress.mapped };
  const windows = { ...progress.windows };
  const claimed = new Set(Object.values(mapped));
  let matchedThisPass = false;

  const noteWindow = (oldWindowId: number, newWindowId: number) => {
    const key = String(oldWindowId);
    if (key in windows) return;
    windows[key] = newWindowId;
    matchedThisPass = true;
  };

  // Pass 1: entries whose tab is still there under the same id.
  const unresolved: SnapshotTab[] = [];
  for (const entry of snapshot.tabs) {
    if (String(entry.tabId) in mapped) continue;

    const tab = liveById.get(entry.tabId);
    if (tab && !claimed.has(tab.id) && tabUrl(tab) === entry.url) {
      mapped[String(entry.tabId)] = tab.id;
      claimed.add(tab.id);
      noteWindow(entry.windowId, tab.windowId);
    } else {
      unresolved.push(entry);
    }
  }

  // Pass 2: match the rest by url, best-informed entries first (see
  // SnapshotTab.tier). Within a tier, entries with a url no other entry shares
  // go first — they're unambiguous, and they establish which new window each
  // old window became before the ambiguous ones have to choose.
  const urlCounts = new Map<string, number>();
  for (const entry of unresolved) {
    urlCounts.set(entry.url, (urlCounts.get(entry.url) ?? 0) + 1);
  }
  const ordered = [...unresolved].sort(
    (a, b) =>
      (a.tier ?? 0) - (b.tier ?? 0) ||
      (urlCounts.get(a.url) ?? 0) - (urlCounts.get(b.url) ?? 0) ||
      byWindowThenIndex(a, b),
  );

  const candidatesByUrl = new Map<string, LiveTab[]>();
  for (const tab of [...live].sort((a, b) =>
    byWindowThenIndex(
      { windowId: a.windowId, index: a.index ?? 0 },
      { windowId: b.windowId, index: b.index ?? 0 },
    ),
  )) {
    const url = tabUrl(tab);
    if (!url || (blankUrl && url.startsWith(blankUrl))) continue;
    if (claimed.has(tab.id) || pinTabIds.has(tab.id)) continue;
    if (excludeTabIds?.has(tab.id)) continue;
    const list = candidatesByUrl.get(url) ?? [];
    list.push(tab);
    candidatesByUrl.set(url, list);
  }

  for (const entry of ordered) {
    const pool = (candidatesByUrl.get(entry.url) ?? []).filter(
      (tab) => !claimed.has(tab.id),
    );
    if (pool.length === 0) continue;

    const targetWindowId = windows[String(entry.windowId)];
    let best = pool[0];
    let bestScore = -1;
    for (const tab of pool) {
      const score =
        (tab.windowId === targetWindowId ? 2 : 0) +
        ((tab.index ?? 0) === entry.index ? 1 : 0);
      if (score > bestScore) {
        best = tab;
        bestScore = score;
      }
    }

    mapped[String(entry.tabId)] = best.id;
    claimed.add(best.id);
    noteWindow(entry.windowId, best.windowId);
    matchedThisPass = true;
  }

  const pending = snapshot.tabs.filter(
    (entry) => !(String(entry.tabId) in mapped),
  ).length;
  const healUntil = matchedThisPass
    ? now + RESTORE_HEAL_MS
    : progress.healUntil;
  const nextProgress: RestoreProgress = { mapped, windows, healUntil };

  if (now > healUntil) return { state, progress: nextProgress, pending };

  // (Re-)apply the bindings of every matched tab that moved to a new id. A tab
  // matched in place already carries its bindings under that id.
  let changed = false;
  const tabSpaces = { ...state.tabSpaces };
  const tabAliases = { ...state.tabAliases };
  const tabGroupMembership = { ...(state.tabGroupMembership ?? {}) };
  const groupsToRestore = new Map<string, SnapshotGroup>();
  const existingGroupPinned = new Map<string, boolean>();
  for (const space of state.spaces) {
    for (const group of space.groups ?? []) {
      existingGroupPinned.set(group.id, !!group.pinned);
    }
  }

  const setKey = (
    record: Record<string, string>,
    key: string,
    value: string | null,
  ) => {
    if (value === null) {
      if (!(key in record)) return;
      delete record[key];
    } else {
      if (record[key] === value) return;
      record[key] = value;
    }
    changed = true;
  };

  for (const entry of snapshot.tabs) {
    const newTabId = mapped[String(entry.tabId)];
    if (newTabId === undefined || newTabId === entry.tabId) continue;
    if (!liveById.has(newTabId) || pinTabIds.has(newTabId)) continue;
    if (!spaceIds.has(entry.spaceId)) continue;

    const key = String(newTabId);
    setKey(tabSpaces, key, entry.spaceId);
    setKey(tabAliases, key, entry.alias || null);

    const snapshotGroup = entry.groupId
      ? snapshotGroupById.get(entry.groupId)
      : undefined;
    const groupUsable =
      !!snapshotGroup &&
      snapshotGroup.spaceId === entry.spaceId &&
      existingGroupPinned.get(snapshotGroup.id) !== true;

    if (snapshotGroup && groupUsable) {
      setKey(tabGroupMembership, key, snapshotGroup.id);
      if (!existingGroupPinned.has(snapshotGroup.id)) {
        groupsToRestore.set(snapshotGroup.id, snapshotGroup);
      }
    } else {
      setKey(tabGroupMembership, key, null);
    }
  }

  // Carry each old window's active space over to the window it became. When
  // several old windows collapse into one, the lowest-numbered wins.
  const activeSpaceByWindowId = { ...state.activeSpaceByWindowId };
  const assignedNewWindows = new Set<number>();
  for (const oldKey of Object.keys(windows).sort(
    (a, b) => Number(a) - Number(b),
  )) {
    const newWindowId = windows[oldKey];
    if (assignedNewWindows.has(newWindowId)) continue;
    assignedNewWindows.add(newWindowId);

    const spaceId = snapshot.activeSpaceByWindowId[oldKey];
    if (!spaceId || !spaceIds.has(spaceId)) continue;
    // Already showing it (explicitly, or through the default): nothing to do.
    if (getActiveSpaceId(state, newWindowId) === spaceId) continue;
    setKey(activeSpaceByWindowId, String(newWindowId), spaceId);
  }

  // ...and each space's remembered tab, once both it and its window are known.
  const lastActiveTabBySpace = { ...state.lastActiveTabBySpace };
  for (const [key, oldTabId] of Object.entries(snapshot.lastActiveTabBySpace)) {
    const separator = key.indexOf(':');
    if (separator === -1) continue;

    const newWindowId = windows[key.slice(0, separator)];
    const newTabId = mapped[String(oldTabId)];
    const spaceId = key.slice(separator + 1);
    if (newWindowId === undefined || newTabId === undefined) continue;
    if (!spaceIds.has(spaceId) || !liveById.has(newTabId)) continue;

    const newKey = `${newWindowId}:${spaceId}`;
    if (newKey in lastActiveTabBySpace) continue;

    lastActiveTabBySpace[newKey] = newTabId;
    changed = true;
  }

  if (!changed && groupsToRestore.size === 0) {
    return { state, progress: nextProgress, pending };
  }

  const spaces =
    groupsToRestore.size === 0
      ? state.spaces
      : state.spaces.map((space) => {
          const restored: FantabGroup[] = [...groupsToRestore.values()]
            .filter((group) => group.spaceId === space.id)
            .map((group) => ({
              id: group.id,
              title: group.title,
              pinned: false,
              collapsed: group.collapsed,
              peek: false,
              order: group.order,
              createdAt: group.createdAt,
            }));
          return restored.length > 0
            ? { ...space, groups: [...(space.groups ?? []), ...restored] }
            : space;
        });

  return {
    state: {
      ...state,
      spaces,
      tabSpaces,
      tabAliases,
      tabGroupMembership,
      activeSpaceByWindowId,
      lastActiveTabBySpace,
    },
    progress: nextProgress,
    pending,
  };
}
