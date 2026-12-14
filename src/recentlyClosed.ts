/**
 * Recently closed tabs, tracked by fantab itself rather than through
 * `chrome.sessions` so it needs no extra permission and — unlike Chrome's own
 * reopen — a tab comes back in its space, with its custom title and folder.
 */
export const RECENTLY_CLOSED_KEY = 'fantab_recently_closed';
export const RECENTLY_CLOSED_LIMIT = 25;
/** How many entries a space's list shows in the panel. */
export const RECENTLY_CLOSED_PANEL_LIMIT = 10;

export interface ClosedTab {
  id: string;
  url: string;
  title: string;
  alias: string | null;
  spaceId: string;
  /** Unpinned folder the tab was in, or null. */
  groupId: string | null;
  windowId: number;
  index: number;
  closedAt: number;
}

/** What the panel needs to list a closed tab. */
export interface ClosedTabSummary {
  id: string;
  url: string;
  title: string;
  closedAt: number;
}

function isClosedTab(value: unknown): value is ClosedTab {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Partial<ClosedTab>;
  return (
    typeof candidate.id === 'string' &&
    typeof candidate.url === 'string' &&
    typeof candidate.spaceId === 'string' &&
    typeof candidate.closedAt === 'number'
  );
}

export function normalizeClosedTabs(value: unknown): ClosedTab[] {
  if (!Array.isArray(value)) return [];
  return value.filter(isClosedTab).map((entry) => ({
    id: entry.id,
    url: entry.url,
    title: typeof entry.title === 'string' ? entry.title : '',
    alias: typeof entry.alias === 'string' ? entry.alias : null,
    spaceId: entry.spaceId,
    groupId: typeof entry.groupId === 'string' ? entry.groupId : null,
    windowId: typeof entry.windowId === 'number' ? entry.windowId : -1,
    index: typeof entry.index === 'number' ? entry.index : -1,
    closedAt: entry.closedAt,
  }));
}

/**
 * Add a closed tab to the front of the list. An older entry for the same url in
 * the same space is replaced, so closing a page twice doesn't list it twice.
 */
export function pushClosedTab(
  list: ClosedTab[],
  entry: ClosedTab,
  limit = RECENTLY_CLOSED_LIMIT,
): ClosedTab[] {
  return [
    entry,
    ...list.filter(
      (existing) =>
        existing.id !== entry.id &&
        !(existing.url === entry.url && existing.spaceId === entry.spaceId),
    ),
  ].slice(0, limit);
}

export function removeClosedTab(list: ClosedTab[], id: string): ClosedTab[] {
  return list.filter((entry) => entry.id !== id);
}

export function closedTabsForSpace(
  list: ClosedTab[],
  spaceId: string,
  limit = RECENTLY_CLOSED_PANEL_LIMIT,
): ClosedTabSummary[] {
  return list
    .filter((entry) => entry.spaceId === spaceId)
    .sort((a, b) => b.closedAt - a.closedAt)
    .slice(0, limit)
    .map((entry) => ({
      id: entry.id,
      url: entry.url,
      title: entry.alias || entry.title || entry.url,
      closedAt: entry.closedAt,
    }));
}

export async function loadRecentlyClosed(): Promise<ClosedTab[]> {
  const result = await chrome.storage.local.get(RECENTLY_CLOSED_KEY);
  return normalizeClosedTabs(result[RECENTLY_CLOSED_KEY]);
}

export async function saveRecentlyClosed(list: ClosedTab[]): Promise<void> {
  await chrome.storage.local.set({ [RECENTLY_CLOSED_KEY]: list });
}

/** Compact age for a closed tab: "now", "12m", "3h", "5d". */
export function formatShortAge(closedAt: number, now = Date.now()): string {
  const minutes = Math.floor(Math.max(0, now - closedAt) / 60000);
  if (minutes < 1) return 'now';
  if (minutes < 60) return `${minutes}m`;

  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;

  return `${Math.floor(hours / 24)}d`;
}
