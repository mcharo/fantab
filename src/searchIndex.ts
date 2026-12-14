import { getActiveSpaceId } from './storage';
import type { SearchEntry, StoredStateV8 } from './types';

interface BuildSearchIndexInput {
  state: StoredStateV8;
  tabs: chrome.tabs.Tab[];
  /** The window whose panel is searching. */
  windowId: number | null;
  /** Extension placeholder page URL; matching tabs are left out. */
  blankUrl?: string;
}

function tabUrl(tab: chrome.tabs.Tab): string {
  return tab.url ?? tab.pendingUrl ?? '';
}

/**
 * Everything a panel's search can reach that its own list doesn't show: this
 * window's tabs in other spaces, every tab in other windows, and the home pins
 * of other spaces (open here or not). The panel's own rows — the active space's
 * pins and this window's tabs in it — are left out so nothing is listed twice.
 */
export function buildSearchIndex({
  state,
  tabs,
  windowId,
  blankUrl,
}: BuildSearchIndexInput): SearchEntry[] {
  const activeSpaceId = getActiveSpaceId(state, windowId);
  const spaceById = new Map(state.spaces.map((space) => [space.id, space]));
  const liveById = new Map(
    tabs
      .filter(
        (tab): tab is chrome.tabs.Tab & { id: number } =>
          typeof tab.id === 'number',
      )
      .map((tab) => [tab.id, tab]),
  );
  const pinTabIds = new Set(
    state.spaces.flatMap((space) =>
      space.homePins.flatMap((pin) =>
        pin.instances.map((instance) => instance.tabId),
      ),
    ),
  );
  const entries: SearchEntry[] = [];

  for (const tab of tabs) {
    if (typeof tab.id !== 'number') continue;
    if (pinTabIds.has(tab.id)) continue;

    const url = tabUrl(tab);
    if (!url || (blankUrl && url.startsWith(blankUrl))) continue;

    const space = spaceById.get(state.tabSpaces[String(tab.id)] ?? '');
    if (!space) continue;

    const sameWindow = windowId !== null && tab.windowId === windowId;
    if (sameWindow && space.id === activeSpaceId) continue;

    entries.push({
      key: `x:tab:${tab.id}`,
      tabId: tab.id,
      homePinId: null,
      windowId: tab.windowId ?? null,
      spaceId: space.id,
      spaceName: space.name,
      spaceIcon: space.icon,
      title: state.tabAliases[String(tab.id)] ?? tab.title ?? url,
      url,
      otherWindow: !sameWindow,
    });
  }

  for (const space of [...state.spaces].sort((a, b) => a.order - b.order)) {
    if (space.id === activeSpaceId) continue;

    for (const pin of [...space.homePins].sort((a, b) => a.order - b.order)) {
      const instance = pin.instances.find(
        (candidate) =>
          candidate.windowId === windowId && liveById.has(candidate.tabId),
      );
      const tab = instance ? liveById.get(instance.tabId) : undefined;

      entries.push({
        key: `x:pin:${pin.id}`,
        tabId: tab?.id ?? null,
        homePinId: pin.id,
        windowId: tab ? windowId : null,
        spaceId: space.id,
        spaceName: space.name,
        spaceIcon: space.icon,
        title: pin.alias,
        url: (tab && tabUrl(tab)) || pin.homeUrl,
        otherWindow: false,
      });
    }
  }

  return entries;
}

export function searchEntryMatchesQuery(
  entry: SearchEntry,
  query: string,
): boolean {
  const normalizedQuery = query.trim().toLowerCase();
  if (!normalizedQuery) return false;

  return [entry.title, entry.url, entry.spaceName].some((value) =>
    value.toLowerCase().includes(normalizedQuery),
  );
}
