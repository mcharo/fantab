import {
  PENDING_SEARCH_FOCUS_KEY,
  UNDO_PRESERVING_ACTIONS,
  type ContentRequestMessage,
  type ExportSpaceDataResponse,
  type LinkRoutingPolicy,
  type MediaStateChangedMessage,
  type Message,
  type OpenExternalLinkFromHomePinResponse,
  type RequestMediaReportMessage,
  type RequestMessage,
} from './messaging';
import {
  buildPortableSpaceData,
  parsePortableSpaceData,
} from './portableSpaceData';
import {
  isAtHome,
  isHttpUrl,
  isSameSiteAsHomeUrl,
  normalizeHomeUrl,
} from './lib/url';
import { visibleGroupTabs } from './lib/folderView';
import {
  buildPanelState,
  nextFocusTabIdAfterClose,
  type CloseFocusTab,
} from './panelState';
import {
  buildActiveMedia,
  MediaRegistry,
  pickActiveMediaTabId,
  type SerializedMediaRegistry,
} from './mediaRegistry';
import {
  loadRecentlyClosed,
  pushClosedTab,
  removeClosedTab,
  saveRecentlyClosed,
  type ClosedTab,
} from './recentlyClosed';
import { buildSearchIndex } from './searchIndex';
import {
  buildTabSnapshot,
  createEmptySnapshot,
  dropRestoredClosedTabs,
  EMPTY_RESTORE_PROGRESS,
  isTabSnapshot,
  restorableSnapshot,
  restoreTabsFromSnapshot,
  retireClosedWindows,
  TAB_SNAPSHOT_KEY,
  toPersistedSnapshot,
  type RestoreProgress,
  type TabSnapshot,
} from './tabSnapshot';
import type {
  ActiveMedia,
  HomePin,
  PanelGroup,
  PanelState,
  PanelTab,
  SearchEntry,
  Space,
  StoredStateV8,
  TabMediaState,
} from './types';
import {
  addHomePin,
  addHomePinToGroup,
  assignTabToSpace,
  createDefaultState,
  createGroup,
  createSpace,
  deleteSpace,
  demoteHomePinToTab,
  findGroupById,
  findHomePinById,
  findHomePinByTabId,
  getActiveSpace,
  getHomePinInstanceForWindow,
  getHomePinTabIds,
  getRememberedActiveTabId,
  generateId,
  loadState,
  migrateTabId,
  moveGroupToSpace,
  moveHomePinRelativeTo,
  moveHomePinToSpace,
  moveSpaceRelativeTo,
  planUnpinnedReorder,
  reattachHomePinsToRestoredTabs,
  reconcileStateForTabs,
  rememberActiveTabForSpace,
  removeGroup,
  removeHomePin,
  removeTabAlias,
  removeTabFromGroup,
  renameSpace,
  renameTabAlias,
  reorderPinnedSection,
  saveState,
  setGroupPinned,
  setHomePinGroup,
  setTabGroup,
  statesEqual,
  STORAGE_KEY,
  switchSpace,
  unpinGroup,
  updateGroup,
  updateHomePin,
  updateSpaceDetails,
  upsertHomePinInstance,
} from './storage';
import {
  loadPreferences,
  PREFERENCES_KEY,
  savePreferences,
  type Preferences,
} from './preferences';
import {
  decideSyncConvergence,
  getSyncState,
  hashPayload,
  hasStoredSyncData,
  isSeedableProjection,
  isSyncStorageKey,
  mergeSyncedPreferences,
  mergeSyncIntoState,
  projectSyncable,
  readSync,
  saveSyncState,
  writeSync,
  type SyncMeta,
  type SyncPayload,
  type SyncState,
} from './sync';

const COPY_CURRENT_URL_COMMAND = 'copy-current-url';
const SWITCH_SPACE_COMMAND_PREFIX = 'switch-space-';
const SEARCH_TABS_COMMAND = 'search-tabs';
const NEXT_SPACE_COMMAND = 'next-space';
const PREVIOUS_SPACE_COMMAND = 'previous-space';
const TOGGLE_PIN_COMMAND = 'toggle-pin-current-tab';
const GO_HOME_COMMAND = 'go-home-current-tab';
const MOVE_TAB_TO_NEXT_SPACE_COMMAND = 'move-tab-to-next-space';
const MOVE_TAB_TO_PREVIOUS_SPACE_COMMAND = 'move-tab-to-previous-space';
const OFFSCREEN_DOCUMENT_PATH = 'offscreen.html';
const BLANK_PAGE_PATH = 'blank.html';
const REQUEST_ACTIONS = new Set<RequestMessage['action']>([
  'GET_PANEL_STATE',
  'CREATE_TAB',
  'OPEN_URLS',
  'MOVE_TABS_TO_WINDOW',
  'FOCUS_TAB',
  'GET_SEARCH_INDEX',
  'RELOAD_TABS',
  'DUPLICATE_TABS',
  'DISCARD_TABS',
  'REOPEN_CLOSED_TAB',
  'CLEAR_RECENTLY_CLOSED',
  'UNDO',
  'ACTIVATE_TAB',
  'CLOSE_TAB',
  'CLOSE_TABS',
  'PRESERVE_CLOSE_FOCUS',
  'REORDER_SECTION',
  'SET_TAB_MUTED',
  'SELECT_MEDIA_SOURCE',
  'CREATE_HOME_PIN',
  'CREATE_HOME_PINS',
  'REMOVE_HOME_PIN',
  'REMOVE_HOME_PINS',
  'EDIT_HOME_PIN_URL',
  'RENAME_TAB_ALIAS',
  'GO_HOME',
  'REOPEN_HOME_PIN',
  'MOVE_TAB_TO_SPACE',
  'MOVE_TABS_TO_SPACE',
  'MOVE_GROUP_TO_SPACE',
  'EXPORT_SPACE_DATA',
  'IMPORT_SPACE_DATA',
  'RESET_SPACE_DATA',
  'SWITCH_SPACE',
  'SWITCH_SPACE_BY_INDEX',
  'CREATE_SPACE',
  'RENAME_SPACE',
  'UPDATE_SPACE',
  'DELETE_SPACE',
  'REORDER_SPACES',
  'CREATE_GROUP',
  'UPDATE_GROUP',
  'MOVE_TO_GROUP',
  'MOVE_MEMBERS_TO_GROUP',
  'REMOVE_FROM_GROUP',
  'REMOVE_MEMBERS_FROM_GROUP',
  'PIN_GROUP',
  'UNPIN_GROUP',
  'OPEN_ALL_IN_GROUP',
  'CLOSE_GROUP',
  'DELETE_GROUP',
]);
const CONTENT_REQUEST_ACTIONS = new Set<ContentRequestMessage['action']>([
  'GET_LINK_ROUTING_POLICY',
  'OPEN_EXTERNAL_LINK_FROM_HOME_PIN',
]);

let homePinInstanceMutationQueue: Promise<void> = Promise.resolve();

function serializeHomePinInstanceMutation<T>(
  mutation: () => Promise<T>,
): Promise<T> {
  const result = homePinInstanceMutationQueue.then(mutation, mutation);
  homePinInstanceMutationQueue = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
}
const EMPTY_LINK_ROUTING_POLICY: LinkRoutingPolicy = {
  isHomePin: false,
  homeUrl: null,
};
let creatingOffscreenDocument: Promise<void> | null = null;

// Per-tab media state reported by content scripts. Chrome's tabs API exposes
// audio (`audible`) but nothing about video or fine-grained playback, so we
// track it from content-script media events. This drives both the per-row
// picture-in-picture button and the side panel's player bar (which follows the
// most recently played tab, unless the user picked one).
//
// A steadily-playing tab fires no further media events, so once the MV3 service
// worker is torn down after idle the rebuilt worker would have an empty registry
// (and the player bar would vanish) until the user next interacts with the page.
// To survive restarts we mirror the registry to session storage (in-memory,
// cleared on browser close) and rehydrate on startup.
const mediaRegistry = new MediaRegistry();
const MEDIA_REGISTRY_SESSION_KEY = 'mediaRegistryState';

// Resolves once the registry has been restored from session storage. Every path
// that reads or mutates the registry awaits this so a report or panel request
// arriving right after the worker spins up can't race the restore.
const mediaRegistryHydrated: Promise<void> = (async () => {
  try {
    const stored = await chrome.storage.session.get(MEDIA_REGISTRY_SESSION_KEY);
    mediaRegistry.hydrate(
      stored[MEDIA_REGISTRY_SESSION_KEY] as SerializedMediaRegistry | undefined,
    );
  } catch {
    // No snapshot yet (first run) or session storage unavailable.
  }
})();

function persistMediaRegistry(): void {
  void chrome.storage.session
    .set({ [MEDIA_REGISTRY_SESSION_KEY]: mediaRegistry.serialize() })
    .catch(() => {
      // Best-effort: a missed write just means a possible rebuild on next wake.
    });
}

async function applyMediaUpdate(
  tabId: number,
  windowId: number | null,
  state: TabMediaState,
): Promise<void> {
  await mediaRegistryHydrated;
  if (!mediaRegistry.update(tabId, windowId, state)) return;
  persistMediaRegistry();
  void broadcastPanelState();
}

/**
 * Drop the media record of a tab that is still open (its page changed).
 * Resolves to whether there was one.
 */
async function evictMediaTab(tabId: number): Promise<boolean> {
  await mediaRegistryHydrated;
  if (!mediaRegistry.remove(tabId)) return false;
  persistMediaRegistry();
  broadcastSoon();
  return true;
}

/** Drop everything the registry holds for a closed tab. */
async function forgetMediaTab(tabId: number): Promise<void> {
  await mediaRegistryHydrated;
  if (!mediaRegistry.forget(tabId)) return;
  persistMediaRegistry();
  broadcastSoon();
}

/** Carry the registry over to the id Chrome replaced a tab with. */
async function replaceMediaTab(
  removedTabId: number,
  addedTabId: number,
): Promise<void> {
  await mediaRegistryHydrated;
  if (!mediaRegistry.replaceTab(removedTabId, addedTabId)) return;
  persistMediaRegistry();
  broadcastSoon();
}

interface CopyToClipboardResponse {
  copied: boolean;
  error?: string;
}

function isRequestMessage(message: Message): message is RequestMessage {
  return REQUEST_ACTIONS.has(message.action as RequestMessage['action']);
}

function isContentRequestMessage(
  message: Message,
): message is ContentRequestMessage {
  return CONTENT_REQUEST_ACTIONS.has(
    message.action as ContentRequestMessage['action'],
  );
}

async function getCurrentWindowId(): Promise<number | null> {
  const [activeTab] = await chrome.tabs.query({
    active: true,
    currentWindow: true,
  });

  if (typeof activeTab?.windowId === 'number') return activeTab.windowId;

  const [firstTab] = await chrome.tabs.query({ currentWindow: true });
  return typeof firstTab?.windowId === 'number' ? firstTab.windowId : null;
}

// Reconciling reads the state, adjusts it to the live tabs and writes it back.
// It runs on every panel refresh, so it routinely overlaps a handler that has
// just created a tab and is about to bind it (space, title, folder). Without
// the lock, a reconcile that read just before that bind could write just after
// it and erase it. Both go through this queue, which makes each read-and-write
// atomic with respect to the other. Callbacks must not re-enter the queue.
let stateWriteQueue: Promise<void> = Promise.resolve();

function withStateLock<T>(task: () => Promise<T>): Promise<T> {
  const result = stateWriteQueue.then(task, task);
  stateWriteQueue = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
}

// Apply a synchronous change to the freshest stored state. For binding tabs a
// handler has just created; `change` returns the same reference to skip the
// write.
function updateStoredState(
  change: (state: StoredStateV8) => StoredStateV8,
): Promise<StoredStateV8> {
  return withStateLock(async () => {
    const state = await loadState();
    const next = change(state);
    if (next !== state) await saveState(next);
    return next;
  });
}

async function loadReconciledState(
  liveTabs: chrome.tabs.Tab[],
): Promise<StoredStateV8> {
  const reattachUntil = await getReattachDeadline();

  return withStateLock(async () => {
    const state = await loadState();
    const reconciled = reconcileStateForTabs(
      state,
      liveTabs,
      reattachUntil !== null && Date.now() <= reattachUntil,
    );

    if (!statesEqual(state, reconciled)) {
      await saveState(reconciled);
    }

    return reconciled;
  });
}

async function resolveWindowId(
  windowId: number | null | undefined,
): Promise<number | null> {
  return typeof windowId === 'number' ? windowId : getCurrentWindowId();
}

function placeholderUrl(): string {
  return chrome.runtime.getURL(BLANK_PAGE_PATH);
}

function isPlaceholderTab(tab: chrome.tabs.Tab): boolean {
  const url = tab.url ?? tab.pendingUrl ?? '';
  return url.startsWith(placeholderUrl());
}

async function getPanelState(
  requestedWindowId?: number | null,
): Promise<PanelState> {
  const [windowId, allTabs, recentlyClosed] = await Promise.all([
    resolveWindowId(requestedWindowId),
    chrome.tabs.query({}),
    loadRecentlyClosed(),
    mediaRegistryHydrated,
  ]);
  const state = await loadReconciledState(allTabs);

  return buildPanelState({
    tabs: allTabs,
    state,
    windowId,
    recentlyClosed,
    blankUrl: placeholderUrl(),
    videoTabIds: mediaRegistry.videoTabIds(),
    mediaPlaybackByTabId: mediaRegistry.playbackByTabId(),
    ...resolvePanelMedia(allTabs, state, windowId),
  });
}

// Resolve the window's media for the player bar: every tab with media (its
// source picker) and the one it controls, each with the tab's favicon and a
// display label (MediaSession title, else alias, else tab title). Prunes records
// whose tab no longer exists, which can happen if a tab closed while the worker
// was asleep so onRemoved never ran.
//
// The controlled tab is the one the user picked, when it has media; otherwise
// the bar follows playback, and the tab it settles on is remembered so it stays
// put across refreshes (see pickActiveMediaTabId; the foreground tab is passed
// in as the hand-off signal).
function resolvePanelMedia(
  tabs: chrome.tabs.Tab[],
  state: StoredStateV8,
  windowId: number | null,
): Pick<PanelState, 'activeMedia' | 'mediaSources' | 'mediaSourcePinned'> {
  const tabsById = new Map(tabs.map((tab) => [tab.id, tab]));
  let dirty = false;

  const mediaSources: ActiveMedia[] = [];
  for (const tabId of mediaRegistry.sourceTabIds(windowId)) {
    const record = mediaRegistry.get(tabId);
    const tab = tabsById.get(tabId);
    if (!record || !tab) {
      dirty = mediaRegistry.forget(tabId) || dirty;
      continue;
    }

    const alias = state.tabAliases[String(tabId)] ?? '';
    mediaSources.push(
      buildActiveMedia(
        tabId,
        record.state,
        tab.favIconUrl ?? '',
        alias || tab.title || 'Playing media',
      ),
    );
  }

  const activeTab = tabs.find(
    (candidate) =>
      candidate.active && (windowId === null || candidate.windowId === windowId),
  );
  const pinnedTabId = mediaRegistry.getPin(windowId);
  const tabId = pickActiveMediaTabId(mediaRegistry.getRecords(), windowId, {
    pinnedTabId,
    currentTabId: mediaRegistry.getSelection(windowId),
    activeTabId: activeTab?.id ?? null,
  });

  dirty = mediaRegistry.select(windowId, tabId) || dirty;
  if (dirty) persistMediaRegistry();

  return {
    activeMedia: mediaSources.find((source) => source.tabId === tabId) ?? null,
    mediaSources,
    mediaSourcePinned: tabId !== null && tabId === pinnedTabId,
  };
}

async function handleSelectMediaSource(
  tabId: number | null,
  requestedWindowId?: number | null,
): Promise<PanelState> {
  const [windowId] = await Promise.all([
    resolveWindowId(requestedWindowId),
    mediaRegistryHydrated,
  ]);
  if (mediaRegistry.pin(windowId, tabId)) persistMediaRegistry();
  return getPanelState(windowId);
}

function requestMediaReport(tabId: number): void {
  const message: RequestMediaReportMessage = {
    action: 'REQUEST_MEDIA_REPORT',
    payload: {},
  };
  chrome.tabs.sendMessage(tabId, message).catch(() => {
    // No content script on this page (restricted URL, still loading).
  });
}

function isMediaStateChangedMessage(
  message: Message,
): message is MediaStateChangedMessage {
  return message.action === 'MEDIA_STATE_CHANGED';
}

function handleMediaStateChanged(
  sender: chrome.runtime.MessageSender,
  state: TabMediaState,
): void {
  const tabId = sender.tab?.id;
  if (typeof tabId !== 'number') return;

  const windowId = sender.tab?.windowId ?? null;
  void applyMediaUpdate(tabId, windowId, state);
}

async function broadcastPanelState(): Promise<void> {
  // Every tab event and state change funnels through here, which makes it the
  // one place that knows the loose-tab snapshot may be out of date.
  scheduleTabSnapshot();

  try {
    await chrome.runtime.sendMessage({
      action: 'PANEL_STATE_UPDATED',
      payload: {},
    });
  } catch {
    // No open side panel is listening.
  }
}

async function hasOffscreenDocument(): Promise<boolean> {
  if (chrome.offscreen.hasDocument) {
    return chrome.offscreen.hasDocument();
  }

  const contexts = await chrome.runtime.getContexts({
    contextTypes: [chrome.runtime.ContextType.OFFSCREEN_DOCUMENT],
    documentUrls: [chrome.runtime.getURL(OFFSCREEN_DOCUMENT_PATH)],
  });

  return contexts.length > 0;
}

async function ensureOffscreenDocument(): Promise<void> {
  if (await hasOffscreenDocument()) return;

  creatingOffscreenDocument ??= chrome.offscreen
    .createDocument({
      url: OFFSCREEN_DOCUMENT_PATH,
      reasons: [chrome.offscreen.Reason.CLIPBOARD],
      justification: 'Copy the current tab URL from a keyboard shortcut.',
    })
    .finally(() => {
      creatingOffscreenDocument = null;
    });

  await creatingOffscreenDocument;
}

async function copyTextWithOffscreenDocument(text: string): Promise<boolean> {
  await ensureOffscreenDocument();

  const response = (await chrome.runtime.sendMessage({
    action: 'COPY_TO_CLIPBOARD',
    target: 'offscreen',
    payload: { text },
  })) as CopyToClipboardResponse | undefined;

  return response?.copied === true;
}

async function copyTextWithContentScript(
  text: string,
  tabId: number | undefined,
): Promise<boolean> {
  if (typeof tabId !== 'number') return false;

  try {
    const response = (await chrome.tabs.sendMessage(tabId, {
      action: 'COPY_TEXT_TO_CLIPBOARD',
      payload: { text },
    })) as CopyToClipboardResponse | undefined;

    return response?.copied === true;
  } catch {
    return false;
  }
}

async function copyTextToClipboard(
  text: string,
  tabId: number | undefined,
): Promise<boolean> {
  try {
    if (await copyTextWithOffscreenDocument(text)) return true;
  } catch {
    // Try the active tab content script below.
  }

  return copyTextWithContentScript(text, tabId);
}

async function getCommandTab(
  tab?: chrome.tabs.Tab,
): Promise<chrome.tabs.Tab | undefined> {
  if (tab?.url || tab?.pendingUrl) return tab;

  const [activeTab] = await chrome.tabs.query({
    active: true,
    lastFocusedWindow: true,
  });

  return activeTab;
}

async function flashActionBadge(
  tabId: number | undefined,
  text: string,
  color: string,
): Promise<void> {
  const details =
    typeof tabId === 'number' ? { text, tabId } : { text };
  const clearDetails =
    typeof tabId === 'number' ? { text: '', tabId } : { text: '' };

  await chrome.action.setBadgeBackgroundColor({ color });
  await chrome.action.setBadgeText(details);

  setTimeout(() => {
    void chrome.action.setBadgeText(clearDetails);
  }, 1200);
}

async function notifyUrlCopied(tabId: number): Promise<boolean> {
  // Resolves if a side panel received the message, rejects if none is open.
  try {
    await chrome.runtime.sendMessage({
      action: 'URL_COPIED',
      payload: { tabId },
    });
    return true;
  } catch {
    return false;
  }
}

async function handleCopyCurrentUrlCommand(
  tab?: chrome.tabs.Tab,
): Promise<void> {
  const commandTab = await getCommandTab(tab);
  const url = commandTab?.url ?? commandTab?.pendingUrl ?? null;
  if (!url) return;

  const copied = await copyTextToClipboard(url, commandTab?.id);
  if (!copied) {
    await flashActionBadge(commandTab?.id, 'ERR', '#b91c1c');
    return;
  }

  // Prefer an in-panel flourish on the copied tab; fall back to the action
  // badge only when no side panel is open to show it.
  const flourished =
    typeof commandTab?.id === 'number' && (await notifyUrlCopied(commandTab.id));
  if (!flourished) {
    await flashActionBadge(commandTab?.id, 'OK', '#15803d');
  }
}

function getLinkRoutingPolicyForTab(
  state: StoredStateV8,
  tab: chrome.tabs.Tab | undefined,
): LinkRoutingPolicy {
  if (typeof tab?.id !== 'number') return EMPTY_LINK_ROUTING_POLICY;

  const activeSpaceId = getActiveSpace(state, tab.windowId).id;
  const homePin = findHomePinByTabId(state, tab.id, activeSpaceId);

  if (!homePin) return EMPTY_LINK_ROUTING_POLICY;

  return {
    isHomePin: true,
    homeUrl: homePin.homeUrl,
  };
}

async function getStateForLinkRouting(): Promise<StoredStateV8> {
  return loadReconciledState(await chrome.tabs.query({}));
}

async function broadcastLinkRoutingPolicies(
  state?: StoredStateV8,
): Promise<void> {
  try {
    const tabs = await chrome.tabs.query({});
    const routingState = state ?? (await loadReconciledState(tabs));

    await Promise.all(
      tabs.map(async (tab) => {
        if (typeof tab.id !== 'number') return;

        try {
          await chrome.tabs.sendMessage(tab.id, {
            action: 'LINK_ROUTING_POLICY_UPDATED',
            payload: getLinkRoutingPolicyForTab(routingState, tab),
          });
        } catch {
          // The tab may not have a fantab content script, e.g. chrome:// pages.
        }
      }),
    );
  } catch {
    // Best-effort policy refresh; content scripts also request policy on demand.
  }
}

async function saveAndBroadcast(
  state: StoredStateV8,
  windowId?: number | null,
): Promise<PanelState> {
  await saveState(state);
  const panelState = await getPanelState(windowId);

  await broadcastPanelState();
  void broadcastLinkRoutingPolicies(state);

  return panelState;
}

function tabUrl(tab: chrome.tabs.Tab): string {
  return tab.url ?? tab.pendingUrl ?? '';
}

function tabTitle(tab: chrome.tabs.Tab): string {
  return tab.title ?? (tabUrl(tab) || 'Untitled');
}

function createHomePinFromTab(
  tab: chrome.tabs.Tab,
  order: number,
  groupId: string | null = null,
): HomePin {
  return {
    id: generateId(),
    homeUrl: tabUrl(tab),
    alias: tabTitle(tab),
    aliasCustom: false,
    faviconUrl: tab.favIconUrl ?? '',
    instances:
      typeof tab.id === 'number'
        ? [
            {
              tabId: tab.id,
              windowId:
                typeof tab.windowId === 'number' ? tab.windowId : null,
              lastKnownUrl: tabUrl(tab),
              lastKnownTitle: tab.title ?? null,
            },
          ]
        : [],
    lastKnownUrl: tabUrl(tab),
    lastKnownTitle: tab.title ?? null,
    createdAt: Date.now(),
    order,
    groupId,
  };
}

function allPanelGroups(panelState: PanelState): PanelGroup[] {
  return [...panelState.pinnedGroups, ...panelState.unpinnedGroups];
}

function visibleOpenPanelTabs(
  panelState: PanelState,
): Array<PanelTab & { tabId: number }> {
  return [
    ...panelState.homePins,
    ...allPanelGroups(panelState).flatMap(visibleGroupTabs),
    ...panelState.ungroupedTabs,
  ].filter(
    (tab): tab is PanelTab & { tabId: number } =>
      tab.isOpen && typeof tab.tabId === 'number',
  );
}

function openPanelTabs(
  panelState: PanelState,
): Array<PanelTab & { tabId: number }> {
  return [
    ...panelState.homePins,
    ...allPanelGroups(panelState).flatMap((group) => group.tabs),
    ...panelState.ungroupedTabs,
  ].filter(
    (tab): tab is PanelTab & { tabId: number } =>
      tab.isOpen && typeof tab.tabId === 'number',
  );
}

function hasVisibleActiveTab(panelState: PanelState): boolean {
  return visibleOpenPanelTabs(panelState).some(
    (tab) => tab.tabId === panelState.activeTabId,
  );
}

async function activateFirstVisibleTab(panelState: PanelState): Promise<boolean> {
  const firstVisibleTab = visibleOpenPanelTabs(panelState)[0];
  if (!firstVisibleTab) return false;

  await chrome.tabs.update(firstVisibleTab.tabId, { active: true });
  return true;
}

async function activateOpenPanelTab(
  panelState: PanelState,
  tabId: number | null | undefined,
): Promise<boolean> {
  if (typeof tabId !== 'number') return false;
  if (!openPanelTabs(panelState).some((tab) => tab.tabId === tabId)) {
    return false;
  }

  await chrome.tabs.update(tabId, { active: true });
  return true;
}

async function createTabInWindow(
  windowId?: number | null,
  url?: string,
): Promise<chrome.tabs.Tab> {
  const createProperties =
    typeof windowId === 'number'
      ? { active: true, url, windowId }
      : { active: true, url };

  return chrome.tabs.create(createProperties);
}

async function focusVisibleTabInSpace(
  spaceId: string,
  windowId?: number | null,
  preferredTabId?: number | null,
): Promise<PanelState> {
  let panelState = await getPanelState(windowId);

  if (!hasVisibleActiveTab(panelState)) {
    const activatedExistingTab =
      (await activateOpenPanelTab(panelState, preferredTabId)) ||
      (await activateFirstVisibleTab(panelState));

    // No tab is open for this space — park on the blank page rather than
    // reopening a closed pin, so switching in is transparent.
    if (!activatedExistingTab) {
      await parkOnPlaceholder(spaceId, windowId);
    }

    panelState = await getPanelState(windowId);
  }

  return panelState;
}

function tabBelongsToSpace(
  state: StoredStateV8,
  tabId: number,
  space: Space,
): boolean {
  return (
    space.homePins.some((pin) =>
      pin.instances.some((instance) => instance.tabId === tabId),
    ) ||
    state.tabSpaces[String(tabId)] === space.id
  );
}

function spaceIdForTab(state: StoredStateV8, tabId: number): string | null {
  const space = state.spaces.find((candidate) =>
    tabBelongsToSpace(state, tabId, candidate),
  );
  return space?.id ?? null;
}

function rememberActiveTabIfInSpace(
  state: StoredStateV8,
  tab: chrome.tabs.Tab | undefined,
  space: Space,
): StoredStateV8 {
  if (
    typeof tab?.id !== 'number' ||
    typeof tab.windowId !== 'number' ||
    isPlaceholderTab(tab) ||
    !tabBelongsToSpace(state, tab.id, space)
  ) {
    return state;
  }

  return rememberActiveTabForSpace(state, tab.windowId, space.id, tab.id);
}

async function handleCreateSpace(
  name: string,
  windowId?: number | null,
  icon?: unknown,
): Promise<PanelState> {
  const resolvedWindowId = await resolveWindowId(windowId);
  const state = createSpace(
    await loadReconciledState(await chrome.tabs.query({})),
    name,
    resolvedWindowId,
    icon,
  );
  await saveState(state);

  const panelState = await focusVisibleTabInSpace(
    getActiveSpace(state, resolvedWindowId).id,
    resolvedWindowId,
  );

  await broadcastPanelState();
  void broadcastLinkRoutingPolicies();

  return panelState;
}

async function handleCreateTab(
  windowId?: number | null,
): Promise<PanelState> {
  const resolvedWindowId = await resolveWindowId(windowId);
  let state = await loadReconciledState(await chrome.tabs.query({}));
  const activeSpaceId = getActiveSpace(state, resolvedWindowId).id;
  const tab = await createTabInWindow(resolvedWindowId);

  if (typeof tab.id === 'number') {
    state = assignTabToSpace(state, tab.id, activeSpaceId);
    await saveState(state);
  }

  return getPanelState(resolvedWindowId);
}

// Bring dropped items into the target window's active space. A row dragged over
// from another window's fantab names its live tab, which is moved as-is (page
// state, history and custom title intact). Anything else — a link dropped from
// a page, a pin, a tab from another profile — opens its url as a new tab.
async function handleOpenUrls(
  payload: Extract<RequestMessage, { action: 'OPEN_URLS' }>['payload'],
): Promise<PanelState> {
  const resolvedWindowId = await resolveWindowId(payload.windowId);

  // The tab id arrives in a drag payload, which a page could forge, so only
  // honor it when it names a tab that really is showing that url.
  const movedTabIds = new Set<number>();
  if (typeof resolvedWindowId === 'number') {
    const requested: number[] = [];
    for (const item of payload.items) {
      if (typeof item.tabId !== 'number') continue;
      try {
        const tab = await chrome.tabs.get(item.tabId);
        if (tabUrl(tab) === item.url) requested.push(item.tabId);
      } catch {
        // Not a tab in this profile; open its url instead.
      }
    }
    for (const tabId of await moveTabsToWindow(requested, resolvedWindowId)) {
      movedTabIds.add(tabId);
    }
  }

  let state = await loadReconciledState(await chrome.tabs.query({}));
  const activeSpaceId = getActiveSpace(state, resolvedWindowId).id;

  for (const item of payload.items) {
    if (typeof item.tabId === 'number' && movedTabIds.has(item.tabId)) continue;
    if (!isHttpUrl(item.url)) continue;
    const tab = await createTabInWindow(resolvedWindowId, item.url);
    if (typeof tab.id !== 'number') continue;
    state = assignTabToSpace(state, tab.id, activeSpaceId);
    const alias = item.alias?.trim();
    if (alias) state = renameTabAlias(state, tab.id, alias);
  }

  await saveState(state);
  return getPanelState(resolvedWindowId);
}

/**
 * Move live tabs into another window, or a new one, and give it focus. The tabs
 * join the target window's active space; a new window opens on the space the
 * first tab came from, so the tabs (and any folder they share) stay together.
 *
 * Skipped: home-pin tabs (a pin is available in every window already), tabs
 * already in the target, and tabs whose incognito mode doesn't match it, which
 * Chrome refuses to move. Resolves to the ids that actually moved.
 */
async function moveTabsToWindow(
  requestedTabIds: number[],
  target: number | 'new',
): Promise<number[]> {
  if (requestedTabIds.length === 0) return [];

  const allTabs = await chrome.tabs.query({});
  let state = await loadReconciledState(allTabs);
  const pinTabIds = new Set(
    state.spaces.flatMap((space) => space.homePins.flatMap(getHomePinTabIds)),
  );

  let targetIncognito: boolean | null = null;
  if (target !== 'new') {
    try {
      const targetWindow = await chrome.windows.get(target);
      if (targetWindow.type !== 'normal') return [];
      targetIncognito = targetWindow.incognito;
    } catch {
      return [];
    }
  }

  const requested = new Set(requestedTabIds);
  const candidates = allTabs
    .filter(
      (tab): tab is chrome.tabs.Tab & { id: number; windowId: number } =>
        typeof tab.id === 'number' &&
        typeof tab.windowId === 'number' &&
        requested.has(tab.id) &&
        !pinTabIds.has(tab.id) &&
        !isPlaceholderTab(tab) &&
        tab.windowId !== target,
    )
    .sort((a, b) => a.windowId - b.windowId || a.index - b.index);
  if (candidates.length === 0) return [];

  const incognito = targetIncognito ?? candidates[0].incognito;
  const moving = candidates.filter((tab) => tab.incognito === incognito);
  if (moving.length === 0) return [];
  const movingIds = moving.map((tab) => tab.id);

  // Keep each source window inside its space once its tabs leave — unless every
  // tab is leaving, in which case Chrome closes the window and parking it on a
  // placeholder would only hold it open.
  for (const sourceWindowId of new Set(moving.map((tab) => tab.windowId))) {
    const leaving = new Set(
      moving
        .filter((tab) => tab.windowId === sourceWindowId)
        .map((tab) => tab.id),
    );
    const staying = allTabs.some(
      (tab) =>
        tab.windowId === sourceWindowId &&
        typeof tab.id === 'number' &&
        !leaving.has(tab.id) &&
        !isPlaceholderTab(tab),
    );
    if (staying) await preserveSpaceFocusBeforeClosing(leaving, sourceWindowId);
  }

  let targetWindowId: number;
  let spaceId: string;
  try {
    if (target === 'new') {
      const [first, ...rest] = movingIds;
      spaceId =
        spaceIdForTab(state, first) ??
        getActiveSpace(state, moving[0].windowId).id;
      const created = await chrome.windows.create({
        tabId: first,
        focused: true,
        incognito,
      });
      if (typeof created?.id !== 'number') return [];
      targetWindowId = created.id;
      if (rest.length > 0) {
        await chrome.tabs.move(rest, { windowId: targetWindowId, index: -1 });
      }
    } else {
      targetWindowId = target;
      spaceId = getActiveSpace(state, target).id;
      await chrome.tabs.move(movingIds, { windowId: target, index: -1 });
    }
  } catch {
    return [];
  }

  // Reload: the moves above fired tab events that may have saved in between.
  state = await loadState();
  if (target === 'new') state = switchSpace(state, spaceId, targetWindowId);
  for (const tabId of movingIds) {
    state = assignTabToSpace(state, tabId, spaceId);
  }
  await saveState(state);

  try {
    await chrome.tabs.update(movingIds[0], { active: true });
    await chrome.windows.update(targetWindowId, { focused: true });
  } catch {
    // The tab or window went away mid-move; the state above is still right.
  }

  await broadcastPanelState();
  return movingIds;
}

async function handleMoveTabsToWindow(
  payload: Extract<RequestMessage, { action: 'MOVE_TABS_TO_WINDOW' }>['payload'],
): Promise<PanelState> {
  await moveTabsToWindow(payload.tabIds, payload.target);
  return getPanelState(payload.windowId);
}

// Activate a tab wherever it lives. The window's space is switched explicitly
// first (rather than left to onActivated) so the panel there never shows the
// old space with a tab from the new one in front.
async function handleFocusTab(
  tabId: number,
  windowId?: number | null,
): Promise<PanelState> {
  const allTabs = await chrome.tabs.query({});
  const tab = allTabs.find((candidate) => candidate.id === tabId);
  if (!tab || typeof tab.windowId !== 'number') return getPanelState(windowId);

  let state = await loadReconciledState(allTabs);
  const spaceId = spaceIdForTab(state, tabId);
  const outgoingSpace = getActiveSpace(state, tab.windowId);

  if (spaceId && spaceId !== outgoingSpace.id) {
    const outgoingActiveTab = allTabs.find(
      (candidate) => candidate.active && candidate.windowId === tab.windowId,
    );
    state = rememberActiveTabIfInSpace(state, outgoingActiveTab, outgoingSpace);
    state = switchSpace(state, spaceId, tab.windowId);
    await saveState(state);
  }

  await chrome.tabs.update(tabId, { active: true });
  await chrome.windows.update(tab.windowId, { focused: true });

  await broadcastPanelState();
  void broadcastLinkRoutingPolicies();

  return getPanelState(windowId);
}

async function handleGetSearchIndex(
  windowId?: number | null,
): Promise<SearchEntry[]> {
  const [resolvedWindowId, allTabs] = await Promise.all([
    resolveWindowId(windowId),
    chrome.tabs.query({}),
  ]);
  const state = await loadReconciledState(allTabs);

  return buildSearchIndex({
    state,
    tabs: allTabs,
    windowId: resolvedWindowId,
    blankUrl: placeholderUrl(),
  });
}

async function handleReloadTabs(
  tabIds: number[],
  windowId?: number | null,
): Promise<PanelState> {
  await Promise.all(
    tabIds.map((tabId) =>
      chrome.tabs.reload(tabId).catch(() => {
        // Tab closed between selection and action.
      }),
    ),
  );
  return getPanelState(windowId);
}

// A copy keeps its original's space, custom title and (unpinned) folder. A
// home pin's copy is a plain tab in the pin's space.
async function handleDuplicateTabs(
  tabIds: number[],
  windowId?: number | null,
): Promise<PanelState> {
  await loadReconciledState(await chrome.tabs.query({}));

  for (const tabId of tabIds) {
    let copy: chrome.tabs.Tab | undefined;
    try {
      copy = await chrome.tabs.duplicate(tabId);
    } catch {
      continue; // Tab closed between selection and action.
    }
    const copyId = copy?.id;
    if (typeof copyId !== 'number') continue;

    await updateStoredState((current) => {
      let state = current;
      const spaceId = spaceIdForTab(state, tabId);
      if (spaceId) state = assignTabToSpace(state, copyId, spaceId);

      const alias = state.tabAliases[String(tabId)];
      if (alias) state = renameTabAlias(state, copyId, alias);

      const groupId = state.tabGroupMembership?.[String(tabId)];
      if (groupId) state = setTabGroup(state, copyId, groupId);
      return state;
    });
  }

  await broadcastPanelState();
  return getPanelState(windowId);
}

// Unload tabs from memory. Chrome won't discard a window's active tab, and may
// hand a discarded tab a new id (migrated by onReplaced).
async function handleDiscardTabs(
  tabIds: number[],
  windowId?: number | null,
): Promise<PanelState> {
  const tabsById = new Map(
    (await chrome.tabs.query({})).map((tab) => [tab.id, tab]),
  );

  for (const tabId of tabIds) {
    const tab = tabsById.get(tabId);
    if (!tab || tab.active || tab.discarded) continue;
    try {
      await chrome.tabs.discard(tabId);
    } catch {
      // Some tabs (playing media, mid-download) refuse to be discarded.
    }
  }

  await broadcastPanelState();
  return getPanelState(windowId);
}

// --- Recently closed tabs ----------------------------------------------------

// Closing several tabs at once fires onRemoved for each; chain the list's
// read-modify-write so they don't overwrite one another.
let recentlyClosedQueue: Promise<void> = Promise.resolve();

function updateRecentlyClosed(
  update: (list: ClosedTab[]) => ClosedTab[],
): Promise<void> {
  recentlyClosedQueue = recentlyClosedQueue
    .then(async () => {
      const list = await loadRecentlyClosed();
      const next = update(list);
      if (next !== list) await saveRecentlyClosed(next);
    })
    .catch(() => {
      // Best-effort: a missed write only costs one entry in the list.
    });
  return recentlyClosedQueue;
}

// onRemoved only reports an id, so what the tab was comes from the last
// snapshot. Only loose web tabs are recorded: a home pin's tab reopens from the
// pin, and internal pages (new tab, settings) are noise.
async function recordClosedTab(tabId: number): Promise<void> {
  const snapshot = await getLiveSnapshot();
  const entry = snapshot?.tabs.find((candidate) => candidate.tabId === tabId);
  if (!entry || !isHttpUrl(entry.url)) return;

  await updateRecentlyClosed((list) =>
    pushClosedTab(list, {
      id: generateId(),
      url: entry.url,
      title: entry.title ?? '',
      alias: entry.alias,
      spaceId: entry.spaceId,
      groupId: entry.groupId,
      windowId: entry.windowId,
      index: entry.index,
      closedAt: Date.now(),
    }),
  );
}

async function handleReopenClosedTab(
  id: string | undefined,
  windowId?: number | null,
): Promise<PanelState> {
  const resolvedWindowId = await resolveWindowId(windowId);
  const allTabs = await chrome.tabs.query({});
  const state = await loadReconciledState(allTabs);
  const activeSpaceId = getActiveSpace(state, resolvedWindowId).id;

  await recentlyClosedQueue;
  const list = await loadRecentlyClosed();
  const entry = id
    ? list.find((candidate) => candidate.id === id)
    : list
        .filter((candidate) => candidate.spaceId === activeSpaceId)
        .sort((a, b) => b.closedAt - a.closedAt)[0];
  if (!entry) return getPanelState(resolvedWindowId);

  const space =
    state.spaces.find((candidate) => candidate.id === entry.spaceId) ??
    getActiveSpace(state, resolvedWindowId);

  // Back into its old slot when this is the window it was closed in.
  const windowTabCount = allTabs.filter(
    (tab) => tab.windowId === resolvedWindowId,
  ).length;
  const index =
    entry.windowId === resolvedWindowId &&
    entry.index >= 0 &&
    entry.index <= windowTabCount
      ? entry.index
      : undefined;

  const tab = await chrome.tabs.create({
    active: true,
    url: entry.url,
    ...(typeof resolvedWindowId === 'number'
      ? { windowId: resolvedWindowId }
      : {}),
    ...(index === undefined ? {} : { index }),
  });

  const tabId = tab.id;
  if (typeof tabId === 'number') {
    await updateStoredState((current) => {
      // The space or folder may have been deleted since the tab was closed.
      const target =
        current.spaces.find((candidate) => candidate.id === space.id) ??
        getActiveSpace(current, resolvedWindowId);
      let next = assignTabToSpace(current, tabId, target.id);
      if (entry.alias) next = renameTabAlias(next, tabId, entry.alias);
      const folderStillThere = (target.groups ?? []).some(
        (group) => group.id === entry.groupId && !group.pinned,
      );
      if (entry.groupId && folderStillThere) {
        next = setTabGroup(next, tabId, entry.groupId);
      }
      return next;
    });
  }

  await updateRecentlyClosed((current) => removeClosedTab(current, entry.id));
  await broadcastPanelState();
  return getPanelState(resolvedWindowId);
}

async function handleClearRecentlyClosed(
  windowId?: number | null,
): Promise<PanelState> {
  const resolvedWindowId = await resolveWindowId(windowId);
  const state = await loadState();
  const activeSpaceId = getActiveSpace(state, resolvedWindowId).id;

  await updateRecentlyClosed((list) =>
    list.filter((entry) => entry.spaceId !== activeSpaceId),
  );
  await broadcastPanelState();
  return getPanelState(resolvedWindowId);
}

// --- Undo for destructive edits ---------------------------------------------
//
// Removing pins, deleting a space and deleting a pinned folder throw data away
// in one click. Each stashes the state it started from; UNDO puts that state
// back. The stash lives in session storage so a worker restart inside the undo
// window doesn't lose it, and any later edit clears it (see
// UNDO_PRESERVING_ACTIONS) so an undo can never discard newer work.
const UNDO_SESSION_KEY = 'pendingUndo';
const UNDO_TTL_MS = 30000;

interface PendingUndo {
  state: StoredStateV8;
  expiresAt: number;
}

async function stashUndo(state: StoredStateV8): Promise<void> {
  const pending: PendingUndo = { state, expiresAt: Date.now() + UNDO_TTL_MS };
  await chrome.storage.session.set({ [UNDO_SESSION_KEY]: pending });
}

async function clearUndo(): Promise<void> {
  await chrome.storage.session.remove(UNDO_SESSION_KEY);
}

async function handleUndo(windowId?: number | null): Promise<PanelState> {
  const resolvedWindowId = await resolveWindowId(windowId);
  const stored = await chrome.storage.session.get(UNDO_SESSION_KEY);
  const pending = stored[UNDO_SESSION_KEY] as PendingUndo | undefined;
  await clearUndo();

  if (!pending || Date.now() > pending.expiresAt) {
    return getPanelState(resolvedWindowId);
  }

  // Tabs may have opened or closed since the stash; reconcile against what's
  // live so restored bindings never point at a tab that is gone.
  const restored = reconcileStateForTabs(
    pending.state,
    await chrome.tabs.query({}),
  );
  await saveState(restored);

  const panelState = await focusVisibleTabInSpace(
    getActiveSpace(restored, resolvedWindowId).id,
    resolvedWindowId,
  );

  await broadcastPanelState();
  void broadcastLinkRoutingPolicies();

  return panelState;
}

async function handleDeleteSpace(
  spaceId: string,
  windowId?: number | null,
): Promise<PanelState> {
  const resolvedWindowId = await resolveWindowId(windowId);
  const state = await loadState();
  const next = deleteSpace(state, spaceId);
  if (next === state) return getPanelState(resolvedWindowId);

  await stashUndo(state);
  await saveState(next);

  // Deleting the space this window was showing drops it into the fallback
  // space; make sure something from there is in front.
  const panelState = await focusVisibleTabInSpace(
    getActiveSpace(next, resolvedWindowId).id,
    resolvedWindowId,
  );

  await broadcastPanelState();
  void broadcastLinkRoutingPolicies();

  return panelState;
}

function withTabSpaceAssignment(
  state: StoredStateV8,
  tabId: number | null | undefined,
  spaceId: string,
): StoredStateV8 {
  return typeof tabId === 'number'
    ? assignTabToSpace(state, tabId, spaceId)
    : state;
}

async function handleCreateHomePin(
  tabId: number,
  windowId?: number | null,
): Promise<PanelState> {
  let state = await loadState();
  const activeSpace = getActiveSpace(state, windowId);
  if (findHomePinByTabId(state, tabId, activeSpace.id)) {
    return getPanelState(windowId);
  }

  const tab = await chrome.tabs.get(tabId);
  const nextOrder = activeSpace.homePins.reduce(
    (max, pin) => Math.max(max, pin.order),
    -1,
  ) + 1;

  state = withTabSpaceAssignment(
    removeTabAlias(
      addHomePin(state, createHomePinFromTab(tab, nextOrder), activeSpace.id),
      tabId,
    ),
    tabId,
    activeSpace.id,
  );
  return saveAndBroadcast(state, windowId);
}

async function handleCreateHomePins(
  tabIds: number[],
  windowId?: number | null,
): Promise<PanelState> {
  let state = await loadState();
  const activeSpace = getActiveSpace(state, windowId);
  let nextOrder = activeSpace.homePins.reduce(
    (max, pin) => Math.max(max, pin.order),
    -1,
  ) + 1;

  for (const tabId of tabIds) {
    if (findHomePinByTabId(state, tabId, activeSpace.id)) continue;

    let tab: chrome.tabs.Tab;
    try {
      tab = await chrome.tabs.get(tabId);
    } catch {
      continue; // Tab closed between selection and action.
    }

    state = withTabSpaceAssignment(
      removeTabAlias(
        addHomePin(state, createHomePinFromTab(tab, nextOrder), activeSpace.id),
        tabId,
      ),
      tabId,
      activeSpace.id,
    );
    nextOrder += 1;
  }

  return saveAndBroadcast(state, windowId);
}

async function handleRemoveHomePins(
  homePinIds: string[],
  windowId?: number | null,
): Promise<PanelState> {
  const before = await loadState();
  const activeSpaceId = getActiveSpace(before, windowId).id;

  let state = before;
  for (const homePinId of homePinIds) {
    state = removeHomePin(state, homePinId, activeSpaceId);
  }

  if (!statesEqual(before, state)) await stashUndo(before);
  return saveAndBroadcast(state, windowId);
}

async function handleEditHomePinUrl(
  payload: Extract<RequestMessage, { action: 'EDIT_HOME_PIN_URL' }>['payload'],
): Promise<PanelState> {
  const state = await loadState();
  const activeSpaceId = getActiveSpace(state, payload.windowId).id;
  const homeUrl = normalizeHomeUrl(payload.homeUrl);

  if (!homeUrl || !findHomePinById(state, payload.homePinId, activeSpaceId)) {
    return getPanelState(payload.windowId);
  }

  return saveAndBroadcast(
    updateHomePin(state, payload.homePinId, { homeUrl }, activeSpaceId),
    payload.windowId,
  );
}

async function handleRenameTabAlias(
  payload: Extract<RequestMessage, { action: 'RENAME_TAB_ALIAS' }>['payload'],
): Promise<PanelState> {
  let state = await loadState();
  const alias = payload.alias.trim();
  const activeSpaceId = getActiveSpace(state, payload.windowId).id;

  if (payload.homePinId) {
    state = updateHomePin(
      state,
      payload.homePinId,
      { alias, aliasCustom: true },
      activeSpaceId,
    );
  } else if (typeof payload.tabId === 'number') {
    state = renameTabAlias(state, payload.tabId, alias);
  }

  return saveAndBroadcast(state, payload.windowId);
}

async function handleGoHome(
  homePinId: string,
  windowId?: number | null,
): Promise<PanelState> {
  const resolvedWindowId = await resolveWindowId(windowId);
  const state = await loadReconciledState(await chrome.tabs.query({}));
  const activeSpaceId = getActiveSpace(state, resolvedWindowId).id;
  const homePin = findHomePinById(state, homePinId, activeSpaceId);
  const instance = homePin
    ? getHomePinInstanceForWindow(homePin, resolvedWindowId)
    : undefined;

  if (homePin && instance) {
    const tab = await chrome.tabs.get(instance.tabId);

    if (isAtHome(tabUrl(tab), homePin.homeUrl)) {
      await chrome.tabs.reload(instance.tabId);
    } else {
      await chrome.tabs.update(instance.tabId, { url: homePin.homeUrl });
    }
  }

  return getPanelState(resolvedWindowId);
}

function handleReopenHomePin(
  homePinId: string,
  windowId?: number | null,
): Promise<PanelState> {
  return serializeHomePinInstanceMutation(() =>
    reopenHomePinInWindow(homePinId, windowId),
  );
}

async function reopenHomePinInWindow(
  homePinId: string,
  windowId?: number | null,
): Promise<PanelState> {
  const resolvedWindowId = await resolveWindowId(windowId);
  let state = await loadReconciledState(await chrome.tabs.query({}));
  const activeSpaceId = getActiveSpace(state, resolvedWindowId).id;
  const homePin = findHomePinById(state, homePinId, activeSpaceId);
  if (!homePin) return getPanelState(resolvedWindowId);

  const existing = getHomePinInstanceForWindow(homePin, resolvedWindowId);
  if (existing) {
    try {
      await chrome.tabs.update(existing.tabId, { active: true });
      return getPanelState(resolvedWindowId);
    } catch {
      // Reconciliation may be preserving a stale startup binding; replace it.
    }
  }

  const createProperties =
    typeof resolvedWindowId === 'number'
      ? { active: true, url: homePin.homeUrl, windowId: resolvedWindowId }
      : { active: true, url: homePin.homeUrl };

  const tab = await chrome.tabs.create(createProperties);
  if (typeof tab.id !== 'number') return getPanelState(resolvedWindowId);

  state = withTabSpaceAssignment(
    updateHomePin(
      upsertHomePinInstance(
        state,
        homePinId,
        {
          tabId: tab.id,
          windowId:
            typeof tab.windowId === 'number'
              ? tab.windowId
              : resolvedWindowId,
          lastKnownUrl: tab.url ?? tab.pendingUrl ?? homePin.homeUrl,
          lastKnownTitle: tab.title ?? homePin.lastKnownTitle,
        },
        activeSpaceId,
      ),
      homePinId,
      {
        lastKnownUrl: tab.url ?? tab.pendingUrl ?? homePin.homeUrl,
        lastKnownTitle: tab.title ?? homePin.lastKnownTitle,
        faviconUrl: tab.favIconUrl ?? homePin.faviconUrl,
      },
      activeSpaceId,
    ),
    tab.id,
    activeSpaceId,
  );

  return saveAndBroadcast(state, resolvedWindowId);
}

/**
 * Park the window on the hidden placeholder page so an empty space keeps focus
 * instead of jumping to another space's tab. Reuses an existing placeholder if
 * one is around; otherwise creates one. The placeholder is assigned to the
 * space and hidden from the panel.
 */
async function parkOnPlaceholder(
  spaceId: string,
  windowId?: number | null,
): Promise<void> {
  const tabs = await chrome.tabs.query(
    typeof windowId === 'number' ? { windowId } : {},
  );
  const existing = tabs.find(
    (tab): tab is chrome.tabs.Tab & { id: number } =>
      typeof tab.id === 'number' && isPlaceholderTab(tab),
  );

  const placeholder =
    existing ?? (await createTabInWindow(windowId, placeholderUrl()));
  if (typeof placeholder.id !== 'number') return;

  // A freshly created tab is already active; only reused ones need activating.
  if (existing) {
    await chrome.tabs.update(placeholder.id, { active: true });
  }

  await saveState(assignTabToSpace(await loadState(), placeholder.id, spaceId));
}

/**
 * A placeholder is only valid while it is the active tab of its window. Once
 * focus moves elsewhere (a real tab, another space, or it navigated to a real
 * URL), it is redundant and removed. Loop-safe: it never removes the active tab.
 */
async function cleanupPlaceholders(): Promise<void> {
  const tabs = await chrome.tabs.query({});
  const staleIds = tabs
    .filter((tab) => isPlaceholderTab(tab) && !tab.active)
    .map((tab) => tab.id)
    .filter((id): id is number => typeof id === 'number');

  if (staleIds.length > 0) {
    await chrome.tabs.remove(staleIds).catch(() => {
      // Tabs may already be gone.
    });
  }
}

function buildFocusTabs(
  tabs: chrome.tabs.Tab[],
  state: StoredStateV8,
  activeSpace: Space,
): CloseFocusTab[] {
  const homePinTabIds = new Set(
    activeSpace.homePins.flatMap(getHomePinTabIds),
  );

  return tabs
    .filter(
      (tab): tab is chrome.tabs.Tab & { id: number } =>
        typeof tab.id === 'number' && !isPlaceholderTab(tab),
    )
    .map((tab) => ({
      id: tab.id,
      index: tab.index ?? 0,
      windowId: tab.windowId ?? null,
      active: !!tab.active,
      lastAccessed: tab.lastAccessed ?? 0,
      inActiveSpace:
        homePinTabIds.has(tab.id) ||
        state.tabSpaces[String(tab.id)] === activeSpace.id,
    }));
}

async function preserveSpaceFocusBeforeClosing(
  closingTabIds: Set<number>,
  windowId: number | null,
): Promise<void> {
  const allTabs = await chrome.tabs.query({});
  const state = await loadReconciledState(allTabs);
  const activeSpace = getActiveSpace(state, windowId);
  const focusTabs = buildFocusTabs(allTabs, state, activeSpace);

  const nextTabId = nextFocusTabIdAfterClose(focusTabs, closingTabIds, windowId);
  if (nextTabId !== null) {
    await chrome.tabs.update(nextTabId, { active: true });
    return;
  }

  // No same-space tab to fall back to: if we're closing the active tab, park on
  // the placeholder so we stay in this (now empty) space.
  const activeTab = focusTabs.find(
    (tab) => tab.active && (windowId === null || tab.windowId === windowId),
  );
  if (activeTab && closingTabIds.has(activeTab.id)) {
    await parkOnPlaceholder(activeSpace.id, windowId);
  }
}

/**
 * Correct focus after a native close (Cmd+W, tab-strip ×, middle-click) that we
 * couldn't intercept: if Chrome auto-activated a tab from another space, pull
 * focus back into this window's active space (a same-space tab, else the
 * placeholder).
 */
async function keepFocusInActiveSpace(windowId: number): Promise<void> {
  const allTabs = await chrome.tabs.query({});
  const activeTab = allTabs.find(
    (tab) => tab.active && tab.windowId === windowId,
  );
  if (
    !activeTab ||
    typeof activeTab.id !== 'number' ||
    isPlaceholderTab(activeTab)
  ) {
    return;
  }

  const state = await loadReconciledState(allTabs);
  const activeSpace = getActiveSpace(state, windowId);
  const focusTabs = buildFocusTabs(allTabs, state, activeSpace);

  const activeFocus = focusTabs.find((tab) => tab.id === activeTab.id);
  // Chrome kept us in-space already — nothing to correct.
  if (!activeFocus || activeFocus.inActiveSpace) return;

  const nextTabId = nextFocusTabIdAfterClose(
    focusTabs,
    new Set([activeTab.id]),
    windowId,
  );
  if (nextTabId !== null) {
    await chrome.tabs.update(nextTabId, { active: true });
  } else {
    await parkOnPlaceholder(activeSpace.id, windowId);
  }
}

async function handleCloseTab(
  tabId: number,
  windowId?: number | null,
): Promise<PanelState> {
  const resolvedWindowId = await resolveWindowId(windowId);
  await preserveSpaceFocusBeforeClosing(new Set([tabId]), resolvedWindowId);
  await chrome.tabs.remove(tabId);
  return getPanelState(windowId);
}

async function handleCloseTabs(
  tabIds: number[],
  windowId?: number | null,
): Promise<PanelState> {
  if (tabIds.length === 0) return getPanelState(windowId);

  // Some ids may already be gone (e.g. a tab closed during the deferred-close
  // window); only act on tabs that still exist so chrome.tabs.remove doesn't
  // reject the whole batch.
  const liveTabs = await chrome.tabs.query({});
  const liveTabIds = new Set(
    liveTabs
      .map((tab) => tab.id)
      .filter((id): id is number => typeof id === 'number'),
  );
  const toClose = tabIds.filter((id) => liveTabIds.has(id));
  if (toClose.length === 0) return getPanelState(windowId);

  const resolvedWindowId = await resolveWindowId(windowId);
  await preserveSpaceFocusBeforeClosing(new Set(toClose), resolvedWindowId);
  await chrome.tabs.remove(toClose);
  return getPanelState(windowId);
}

// "Close all" defers the actual close: it hides the tabs in the panel and
// starts a restore window. This moves focus off those tabs immediately (to the
// last-used tab in the space, or the blank page) without removing them, so a
// soon-to-close active tab isn't left in front during the window.
async function handlePreserveCloseFocus(
  tabIds: number[],
  windowId?: number | null,
): Promise<PanelState> {
  if (tabIds.length > 0) {
    const resolvedWindowId = await resolveWindowId(windowId);
    await preserveSpaceFocusBeforeClosing(new Set(tabIds), resolvedWindowId);
  }

  return getPanelState(windowId);
}

async function handleCreateGroup(
  payload: Extract<RequestMessage, { action: 'CREATE_GROUP' }>['payload'],
): Promise<PanelState> {
  const { tabIds, homePinIds } = payload;
  if (tabIds.length === 0 && homePinIds.length === 0) {
    return getPanelState(payload.windowId);
  }

  let state = await loadReconciledState(await chrome.tabs.query({}));
  const space = getActiveSpace(state, payload.windowId);
  // A selection that includes home pins (or mixes pins and tabs) becomes a
  // pinned group so every member persists; only-live-tab selections stay loose.
  const pinned = homePinIds.length > 0;

  const created = createGroup(
    state,
    { title: payload.title, pinned },
    space.id,
  );
  state = created.state;
  const groupId = created.groupId;
  if (!groupId) return getPanelState(payload.windowId);

  if (pinned) {
    for (const homePinId of homePinIds) {
      state = setHomePinGroup(state, homePinId, groupId, space.id);
    }
    state = await pinTabsIntoGroup(state, tabIds, groupId, space.id);
  } else {
    for (const tabId of tabIds) {
      state = setTabGroup(state, tabId, groupId);
    }
  }

  return saveAndBroadcast(state, payload.windowId);
}

// Convert live tabs into home pins belonging to a (pinned) group, appending
// them after the space's existing pins.
async function pinTabsIntoGroup(
  state: StoredStateV8,
  tabIds: number[],
  groupId: string,
  spaceId: string,
): Promise<StoredStateV8> {
  let nextState = state;
  const targetSpace = state.spaces.find((space) => space.id === spaceId);
  let nextOrder =
    (targetSpace?.homePins ?? []).reduce(
      (max, pin) => Math.max(max, pin.order),
      -1,
    ) + 1;

  for (const tabId of tabIds) {
    if (findHomePinByTabId(nextState, tabId, spaceId)) continue;

    let tab: chrome.tabs.Tab;
    try {
      tab = await chrome.tabs.get(tabId);
    } catch {
      continue; // Tab closed between selection and action.
    }

    nextState = removeTabFromGroup(
      withTabSpaceAssignment(
        removeTabAlias(
          addHomePin(
            nextState,
            createHomePinFromTab(tab, nextOrder, groupId),
            spaceId,
          ),
          tabId,
        ),
        tabId,
        spaceId,
      ),
      tabId,
    );
    nextOrder += 1;
  }

  return nextState;
}

/** Active-space unpinned live tabs (with strip index + membership) for moves. */
function collectUnpinnedTabs(
  panel: PanelState,
): { tabId: number; index: number; groupId: string | null }[] {
  return [
    ...panel.unpinnedGroups.flatMap((group) => group.tabs),
    ...panel.ungroupedTabs,
  ]
    .filter((tab): tab is PanelTab & { tabId: number } => tab.tabId !== null)
    .map((tab) => ({ tabId: tab.tabId, index: tab.index, groupId: tab.groupId }));
}

async function handleReorderSection(
  payload: Extract<RequestMessage, { action: 'REORDER_SECTION' }>['payload'],
): Promise<PanelState> {
  const { dragged, target, position, windowId } = payload;
  const state = await loadState();
  const activeSpaceId = getActiveSpace(state, windowId).id;

  // Resolve which section the drag belongs to from the dragged unit.
  const draggedPinned =
    dragged.kind === 'pin'
      ? true
      : dragged.kind === 'tab'
        ? false
        : (findGroupById(state, dragged.groupId)?.pinned ?? null);
  if (draggedPinned === null) return getPanelState(windowId);

  if (draggedPinned) {
    // Reordering one folder member relative to another in the same folder is a
    // pin-order move, not a section-unit move (both are inside one unit).
    if (dragged.kind === 'pin' && target.kind === 'pin') {
      const draggedPin = findHomePinById(
        state,
        dragged.homePinId,
        activeSpaceId,
      );
      const targetPin = findHomePinById(
        state,
        target.homePinId,
        activeSpaceId,
      );
      if (
        draggedPin?.groupId &&
        draggedPin.groupId === targetPin?.groupId
      ) {
        return saveAndBroadcast(
          moveHomePinRelativeTo(
            state,
            dragged.homePinId,
            target.homePinId,
            position,
            activeSpaceId,
          ),
          windowId,
        );
      }
    }
    return saveAndBroadcast(
      reorderPinnedSection(state, dragged, target, position, activeSpaceId),
      windowId,
    );
  }

  // Unpinned: realize the new order in the real browser strip.
  const panel = await getPanelState(windowId);
  const plan = planUnpinnedReorder(
    collectUnpinnedTabs(panel),
    dragged,
    target,
    position,
  );
  if (plan) await chrome.tabs.move(plan.tabIds, { index: plan.index });
  return getPanelState(windowId);
}

async function handleMoveToGroup(
  payload: Extract<RequestMessage, { action: 'MOVE_TO_GROUP' }>['payload'],
): Promise<PanelState> {
  let state = await loadState();
  const resolvedWindowId = await resolveWindowId(payload.windowId);
  const space = getActiveSpace(state, resolvedWindowId);
  const group = findGroupById(state, payload.groupId);
  if (!group) return getPanelState(resolvedWindowId);

  if (group.pinned && payload.homePinId) {
    return saveAndBroadcast(
      addHomePinToGroup(state, payload.homePinId, payload.groupId, space.id),
      resolvedWindowId,
    );
  }

  let joiningTabId = payload.tabId;
  if (!group.pinned && payload.homePinId) {
    const pin = findHomePinById(state, payload.homePinId, space.id);
    const instance = pin
      ? getHomePinInstanceForWindow(pin, resolvedWindowId)
      : undefined;
    if (!instance) return getPanelState(resolvedWindowId);
    joiningTabId = instance.tabId;
    state = demoteHomePinToTab(state, payload.homePinId, space.id);
  }

  if (!group.pinned && typeof joiningTabId === 'number') {
    // Place the joining tab just after the folder's current members so the
    // folder keeps its position instead of jumping to the tab's old slot.
    await saveState(state);
    const panel = await getPanelState(resolvedWindowId);
    const plan = planUnpinnedReorder(
      collectUnpinnedTabs(panel),
      { kind: 'tab', tabId: joiningTabId },
      { kind: 'folder', groupId: payload.groupId },
      'after',
    );
    if (plan) await chrome.tabs.move(plan.tabIds, { index: plan.index });
    return saveAndBroadcast(
      setTabGroup(state, joiningTabId, payload.groupId),
      resolvedWindowId,
    );
  }

  return getPanelState(resolvedWindowId);
}

async function handleMoveMembersToGroup(
  payload: Extract<RequestMessage, { action: 'MOVE_MEMBERS_TO_GROUP' }>['payload'],
): Promise<PanelState> {
  const { groupId, tabIds, homePinIds, windowId } = payload;
  let state = await loadReconciledState(await chrome.tabs.query({}));
  const space = getActiveSpace(state, windowId);
  const group = findGroupById(state, groupId);
  if (!group) return getPanelState(windowId);

  if (group.pinned) {
    // Pinned target: existing pins just join; live tabs are pinned as home.
    for (const homePinId of homePinIds) {
      state = addHomePinToGroup(state, homePinId, groupId, space.id);
    }
    state = await pinTabsIntoGroup(state, tabIds, groupId, space.id);
    return saveAndBroadcast(state, windowId);
  }

  // Unpinned target: members end up as live tabs. Open home pins are demoted to
  // loose live tabs first (and persisted) so the strip positioning below sees
  // them as live; closed pins can't join a live folder and are skipped.
  const fromPins: number[] = [];
  for (const homePinId of homePinIds) {
    const pin = findHomePinById(state, homePinId, space.id);
    const instance = pin
      ? getHomePinInstanceForWindow(pin, windowId)
      : undefined;
    if (!pin || !instance) continue;
    state = demoteHomePinToTab(state, homePinId, space.id);
    fromPins.push(instance.tabId);
  }
  const joiningTabIds = [...tabIds, ...fromPins];
  if (joiningTabIds.length === 0) return saveAndBroadcast(state, windowId);
  await saveState(state);

  // Cluster the joining tabs immediately after the folder's existing members so
  // the folder keeps its place. Membership is applied last, so each tab is still
  // loose while planned (mirrors the single-tab join). Reversed so the final
  // strip order matches the selection order.
  for (const tabId of [...joiningTabIds].reverse()) {
    const panel = await getPanelState(windowId);
    const plan = planUnpinnedReorder(
      collectUnpinnedTabs(panel),
      { kind: 'tab', tabId },
      { kind: 'folder', groupId },
      'after',
    );
    if (plan) await chrome.tabs.move(plan.tabIds, { index: plan.index });
  }

  let nextState = await loadState();
  for (const tabId of joiningTabIds) {
    nextState = setTabGroup(nextState, tabId, groupId);
  }
  return saveAndBroadcast(nextState, windowId);
}

async function handleRemoveMembersFromGroup(
  payload: Extract<
    RequestMessage,
    { action: 'REMOVE_MEMBERS_FROM_GROUP' }
  >['payload'],
): Promise<PanelState> {
  let state = await loadState();
  const space = getActiveSpace(state, payload.windowId);

  for (const homePinId of payload.homePinIds) {
    state = setHomePinGroup(state, homePinId, null, space.id);
  }
  for (const tabId of payload.tabIds) {
    state = removeTabFromGroup(state, tabId);
  }

  return saveAndBroadcast(state, payload.windowId);
}

async function handleRemoveFromGroup(
  payload: Extract<RequestMessage, { action: 'REMOVE_FROM_GROUP' }>['payload'],
): Promise<PanelState> {
  let state = await loadState();
  const space = getActiveSpace(state, payload.windowId);

  if (payload.homePinId) {
    state = setHomePinGroup(state, payload.homePinId, null, space.id);
  }
  if (typeof payload.tabId === 'number') {
    state = removeTabFromGroup(state, payload.tabId);
  }

  return saveAndBroadcast(state, payload.windowId);
}

// Pin an unpinned group: its live tabs become home pins (kept open), and the
// group moves to the pinned section keeping its title and color.
async function handlePinGroup(
  groupId: string,
  windowId?: number | null,
): Promise<PanelState> {
  let state = await loadReconciledState(await chrome.tabs.query({}));
  const entry = findGroupById(state, groupId);
  if (!entry || entry.pinned) return getPanelState(windowId);

  const space = getActiveSpace(state, windowId);
  const memberTabIds = Object.entries(state.tabGroupMembership ?? {})
    .filter(([, gid]) => gid === groupId)
    .map(([tabId]) => Number(tabId));

  state = setGroupPinned(state, groupId, true);
  state = await pinTabsIntoGroup(state, memberTabIds, groupId, space.id);

  return saveAndBroadcast(state, windowId);
}

// Unpin a pinned group: it becomes an unpinned group of its currently-open
// tabs; closed member pins are dropped.
async function handleUnpinGroup(
  groupId: string,
  windowId?: number | null,
): Promise<PanelState> {
  const state = await loadState();
  return saveAndBroadcast(unpinGroup(state, groupId), windowId);
}

// Reopen every closed home pin in a pinned group.
function handleOpenAllInGroup(
  groupId: string,
  windowId?: number | null,
): Promise<PanelState> {
  return serializeHomePinInstanceMutation(() =>
    openAllInGroupForWindow(groupId, windowId),
  );
}

async function openAllInGroupForWindow(
  groupId: string,
  windowId?: number | null,
): Promise<PanelState> {
  const resolvedWindowId = await resolveWindowId(windowId);
  const liveTabs = await chrome.tabs.query({});
  const liveTabIds = new Set(
    liveTabs
      .map((tab) => tab.id)
      .filter((tabId): tabId is number => typeof tabId === 'number'),
  );
  let state = await loadReconciledState(liveTabs);
  const space = getActiveSpace(state, resolvedWindowId);
  const group = findGroupById(state, groupId);
  if (!group?.pinned) return getPanelState(resolvedWindowId);

  const closedPins = space.homePins.filter(
    (pin) =>
      pin.groupId === groupId &&
      !liveTabIds.has(
        getHomePinInstanceForWindow(pin, resolvedWindowId)?.tabId ?? -1,
      ),
  );

  for (const pin of closedPins) {
    const createProperties =
      typeof resolvedWindowId === 'number'
        ? { active: false, url: pin.homeUrl, windowId: resolvedWindowId }
        : { active: false, url: pin.homeUrl };

    let tab: chrome.tabs.Tab;
    try {
      tab = await chrome.tabs.create(createProperties);
    } catch {
      continue;
    }
    if (typeof tab.id !== 'number') continue;

    state = withTabSpaceAssignment(
      updateHomePin(
        upsertHomePinInstance(
          state,
          pin.id,
          {
            tabId: tab.id,
            windowId:
              typeof tab.windowId === 'number'
                ? tab.windowId
                : resolvedWindowId,
            lastKnownUrl: tab.url ?? tab.pendingUrl ?? pin.homeUrl,
            lastKnownTitle: tab.title ?? pin.lastKnownTitle,
          },
          space.id,
        ),
        pin.id,
        {
          lastKnownUrl: tab.url ?? tab.pendingUrl ?? pin.homeUrl,
          lastKnownTitle: tab.title ?? pin.lastKnownTitle,
          faviconUrl: tab.favIconUrl ?? pin.faviconUrl,
        },
        space.id,
      ),
      tab.id,
      space.id,
    );
  }

  return saveAndBroadcast(state, resolvedWindowId);
}

// Close every open tab in a group. For an unpinned group this dissolves it
// (reconcile prunes the now-empty group); a pinned group keeps its pins.
async function handleCloseGroup(
  groupId: string,
  windowId?: number | null,
): Promise<PanelState> {
  const resolvedWindowId = await resolveWindowId(windowId);
  const liveTabs = await chrome.tabs.query({});
  const liveTabIds = new Set(
    liveTabs
      .map((tab) => tab.id)
      .filter((tabId): tabId is number => typeof tabId === 'number'),
  );
  const state = await loadReconciledState(liveTabs);
  const entry = findGroupById(state, groupId);
  if (!entry) return getPanelState(resolvedWindowId);

  const space = getActiveSpace(state, resolvedWindowId);
  const tabIds = entry.pinned
    ? space.homePins
        .filter((pin) => pin.groupId === groupId)
        .map((pin) =>
          getHomePinInstanceForWindow(pin, resolvedWindowId),
        )
        .filter(
          (instance): instance is HomePin['instances'][number] =>
            !!instance && liveTabIds.has(instance.tabId),
        )
        .map((instance) => instance.tabId)
    : liveTabs
        .filter(
          (tab): tab is chrome.tabs.Tab & { id: number } =>
            typeof tab.id === 'number' &&
            (resolvedWindowId === null ||
              tab.windowId === resolvedWindowId) &&
            state.tabGroupMembership?.[String(tab.id)] === groupId,
        )
        .map((tab) => tab.id);

  if (tabIds.length > 0) {
    await preserveSpaceFocusBeforeClosing(new Set(tabIds), resolvedWindowId);
    await chrome.tabs.remove(tabIds);
  }

  return getPanelState(resolvedWindowId);
}

// Delete a pinned group along with its home pins (open tabs stay open as loose
// tabs); an unpinned group is simply dissolved, leaving its tabs loose.
// Remove a folder. An unpinned folder's tabs, and a pinned folder's pins when
// `keepMembers` is set, stay behind as loose rows. Otherwise a pinned folder's
// pins go with it, which is undoable.
async function handleDeleteGroup(
  groupId: string,
  windowId?: number | null,
  keepMembers = false,
): Promise<PanelState> {
  const before = await loadState();
  const entry = findGroupById(before, groupId);
  if (!entry) return getPanelState(windowId);

  let state = before;
  if (entry.pinned && !keepMembers) {
    const space = state.spaces.find((candidate) =>
      (candidate.groups ?? []).some((group) => group.id === groupId),
    );
    const memberPinIds = (space?.homePins ?? [])
      .filter((pin) => pin.groupId === groupId)
      .map((pin) => pin.id);
    for (const homePinId of memberPinIds) {
      state = removeHomePin(state, homePinId, space?.id);
    }
    if (memberPinIds.length > 0) await stashUndo(before);
  }

  return saveAndBroadcast(removeGroup(state, groupId), windowId);
}

async function handleMoveTabToSpace(
  payload: Extract<RequestMessage, { action: 'MOVE_TAB_TO_SPACE' }>['payload'],
): Promise<PanelState> {
  const resolvedWindowId = await resolveWindowId(payload.windowId);
  let state = await loadReconciledState(await chrome.tabs.query({}));
  const activeSpaceId = getActiveSpace(state, resolvedWindowId).id;

  if (payload.homePinId) {
    state = moveHomePinToSpace(state, payload.homePinId, payload.spaceId);
  } else if (typeof payload.tabId === 'number') {
    state = assignTabToSpace(state, payload.tabId, payload.spaceId);
  }

  await saveState(state);
  const panelState = await focusVisibleTabInSpace(
    activeSpaceId,
    resolvedWindowId,
  );

  await broadcastPanelState();
  void broadcastLinkRoutingPolicies();

  return panelState;
}

async function handleMoveTabsToSpace(
  payload: Extract<RequestMessage, { action: 'MOVE_TABS_TO_SPACE' }>['payload'],
): Promise<PanelState> {
  const resolvedWindowId = await resolveWindowId(payload.windowId);
  let state = await loadReconciledState(await chrome.tabs.query({}));
  const activeSpaceId = getActiveSpace(state, resolvedWindowId).id;

  for (const homePinId of payload.homePinIds) {
    state = moveHomePinToSpace(state, homePinId, payload.spaceId);
  }
  for (const tabId of payload.tabIds) {
    state = assignTabToSpace(state, tabId, payload.spaceId);
  }

  await saveState(state);
  const panelState = await focusVisibleTabInSpace(
    activeSpaceId,
    resolvedWindowId,
  );

  await broadcastPanelState();
  void broadcastLinkRoutingPolicies();

  return panelState;
}

async function handleMoveGroupToSpace(
  payload: Extract<RequestMessage, { action: 'MOVE_GROUP_TO_SPACE' }>['payload'],
): Promise<PanelState> {
  const resolvedWindowId = await resolveWindowId(payload.windowId);
  let state = await loadReconciledState(await chrome.tabs.query({}));
  const activeSpaceId = getActiveSpace(state, resolvedWindowId).id;

  state = moveGroupToSpace(state, payload.groupId, payload.spaceId);

  await saveState(state);
  const panelState = await focusVisibleTabInSpace(
    activeSpaceId,
    resolvedWindowId,
  );

  await broadcastPanelState();
  void broadcastLinkRoutingPolicies();

  return panelState;
}

async function handleExportSpaceData(): Promise<ExportSpaceDataResponse> {
  const allTabs = await chrome.tabs.query({});
  const state = await loadReconciledState(allTabs);
  const exportedAt = new Date();
  const data = buildPortableSpaceData({
    state,
    tabs: allTabs,
    blankUrl: placeholderUrl(),
    exportedAt,
  });
  const date = exportedAt.toISOString().slice(0, 10);

  return {
    filename: `fantab-spaces-${date}.json`,
    data: `${JSON.stringify(data, null, 2)}\n`,
  };
}

async function handleImportSpaceData(
  payload: Extract<RequestMessage, { action: 'IMPORT_SPACE_DATA' }>['payload'],
): Promise<PanelState> {
  const resolvedWindowId = await resolveWindowId(payload.windowId);
  const imported = parsePortableSpaceData(payload.data);
  let state = switchSpace(
    imported.state,
    imported.state.spaces[0].id,
    resolvedWindowId,
  );

  await saveState(state);

  for (const importedTab of imported.regularTabs) {
    try {
      const tab = await chrome.tabs.create(
        typeof resolvedWindowId === 'number'
          ? {
              active: false,
              url: importedTab.url,
              windowId: resolvedWindowId,
            }
          : { active: false, url: importedTab.url },
      );

      if (typeof tab.id !== 'number') continue;

      state = assignTabToSpace(state, tab.id, importedTab.spaceId);
      if (importedTab.alias) {
        state = renameTabAlias(state, tab.id, importedTab.alias);
      }
    } catch {
      // Some URLs may be browser-restricted on the importing machine.
    }
  }

  await saveState(state);
  const panelState = await focusVisibleTabInSpace(
    getActiveSpace(state, resolvedWindowId).id,
    resolvedWindowId,
  );

  await broadcastPanelState();
  void broadcastLinkRoutingPolicies();

  return panelState;
}

async function handleSwitchSpace(
  spaceId: string,
  windowId?: number | null,
): Promise<PanelState> {
  const resolvedWindowId = await resolveWindowId(windowId);
  const allTabs = await chrome.tabs.query({});
  let state = await loadReconciledState(allTabs);
  const outgoingSpace = getActiveSpace(state, resolvedWindowId);
  const outgoingActiveTab = allTabs.find(
    (tab) => tab.active && tab.windowId === resolvedWindowId,
  );

  state = rememberActiveTabIfInSpace(state, outgoingActiveTab, outgoingSpace);
  state = switchSpace(state, spaceId, resolvedWindowId);
  const targetSpace = getActiveSpace(state, resolvedWindowId);

  const preferredTabId = getRememberedActiveTabId(
    state,
    resolvedWindowId,
    targetSpace.id,
  );
  await saveState(state);

  const panelState = await focusVisibleTabInSpace(
    targetSpace.id,
    resolvedWindowId,
    preferredTabId,
  );

  await broadcastPanelState();
  void broadcastLinkRoutingPolicies();

  return panelState;
}

async function handleSwitchSpaceByIndex(
  index: number,
  windowId?: number | null,
): Promise<PanelState> {
  const resolvedWindowId = await resolveWindowId(windowId);
  const state = await loadReconciledState(await chrome.tabs.query({}));
  const sortedSpaces = [...state.spaces].sort((a, b) => a.order - b.order);
  const targetSpace = sortedSpaces[index];

  if (!targetSpace) return getPanelState(resolvedWindowId);
  return handleSwitchSpace(targetSpace.id, resolvedWindowId);
}

async function handleContentMessage(
  message: ContentRequestMessage,
  sender: chrome.runtime.MessageSender,
): Promise<LinkRoutingPolicy | OpenExternalLinkFromHomePinResponse> {
  const sourceTab = sender.tab;

  switch (message.action) {
    case 'GET_LINK_ROUTING_POLICY':
      return getLinkRoutingPolicyForTab(
        await getStateForLinkRouting(),
        sourceTab,
      );
    case 'OPEN_EXTERNAL_LINK_FROM_HOME_PIN':
      return handleOpenExternalLinkFromHomePin(message.payload.url, sourceTab);
  }
}

async function handleOpenExternalLinkFromHomePin(
  rawUrl: string,
  sourceTab: chrome.tabs.Tab | undefined,
): Promise<OpenExternalLinkFromHomePinResponse> {
  if (
    typeof sourceTab?.id !== 'number' ||
    typeof sourceTab.windowId !== 'number'
  ) {
    return { opened: false };
  }

  let targetUrl: URL;
  try {
    targetUrl = new URL(rawUrl);
  } catch {
    return { opened: false };
  }

  if (targetUrl.protocol !== 'http:' && targetUrl.protocol !== 'https:') {
    return { opened: false };
  }

  const state = await getStateForLinkRouting();
  const activeSpaceId = getActiveSpace(state, sourceTab.windowId).id;
  const homePin = findHomePinByTabId(state, sourceTab.id, activeSpaceId);

  if (!homePin || isSameSiteAsHomeUrl(targetUrl.href, homePin.homeUrl)) {
    return { opened: false };
  }

  const createdTab = await chrome.tabs.create({
    active: true,
    index: sourceTab.index + 1,
    openerTabId: sourceTab.id,
    url: targetUrl.href,
    windowId: sourceTab.windowId,
  });

  if (typeof createdTab.id === 'number') {
    await saveState(assignTabToSpace(state, createdTab.id, activeSpaceId));
  }

  await broadcastPanelState();

  return { opened: true };
}

async function handleMessage(
  message: RequestMessage,
  sender?: chrome.runtime.MessageSender,
): Promise<PanelState | ExportSpaceDataResponse | SearchEntry[]> {
  // Any fresh edit invalidates a pending undo; the destructive handlers below
  // stash a new one after this point.
  if (!UNDO_PRESERVING_ACTIONS.has(message.action) && message.action !== 'UNDO') {
    await clearUndo();
  }

  switch (message.action) {
    case 'GET_PANEL_STATE':
      return getPanelState(message.payload.windowId);
    case 'MOVE_TABS_TO_WINDOW':
      return handleMoveTabsToWindow(message.payload);
    case 'FOCUS_TAB':
      return handleFocusTab(message.payload.tabId, message.payload.windowId);
    case 'GET_SEARCH_INDEX':
      return handleGetSearchIndex(message.payload.windowId);
    case 'RELOAD_TABS':
      return handleReloadTabs(message.payload.tabIds, message.payload.windowId);
    case 'DUPLICATE_TABS':
      return handleDuplicateTabs(
        message.payload.tabIds,
        message.payload.windowId,
      );
    case 'DISCARD_TABS':
      return handleDiscardTabs(
        message.payload.tabIds,
        message.payload.windowId,
      );
    case 'REOPEN_CLOSED_TAB':
      return handleReopenClosedTab(
        message.payload.id,
        message.payload.windowId,
      );
    case 'CLEAR_RECENTLY_CLOSED':
      return handleClearRecentlyClosed(message.payload.windowId);
    case 'UNDO':
      return handleUndo(message.payload.windowId);
    case 'CREATE_TAB':
      return handleCreateTab(message.payload.windowId);
    case 'OPEN_URLS':
      return handleOpenUrls(message.payload);
    case 'ACTIVATE_TAB':
      await chrome.tabs.update(message.payload.tabId, { active: true });
      return getPanelState(message.payload.windowId);
    case 'CLOSE_TAB':
      return handleCloseTab(message.payload.tabId, message.payload.windowId);
    case 'CLOSE_TABS':
      return handleCloseTabs(message.payload.tabIds, message.payload.windowId);
    case 'PRESERVE_CLOSE_FOCUS':
      return handlePreserveCloseFocus(
        message.payload.tabIds,
        message.payload.windowId,
      );
    case 'SET_TAB_MUTED':
      await chrome.tabs.update(message.payload.tabId, {
        muted: message.payload.muted,
      });
      return getPanelState(message.payload.windowId);
    case 'SELECT_MEDIA_SOURCE':
      return handleSelectMediaSource(
        message.payload.tabId,
        message.payload.windowId,
      );
    case 'REORDER_SECTION':
      return handleReorderSection(message.payload);
    case 'CREATE_HOME_PIN':
      return handleCreateHomePin(
        message.payload.tabId,
        message.payload.windowId,
      );
    case 'CREATE_HOME_PINS':
      return handleCreateHomePins(
        message.payload.tabIds,
        message.payload.windowId,
      );
    case 'REMOVE_HOME_PIN':
      return handleRemoveHomePins(
        [message.payload.homePinId],
        message.payload.windowId,
      );
    case 'REMOVE_HOME_PINS':
      return handleRemoveHomePins(
        message.payload.homePinIds,
        message.payload.windowId,
      );
    case 'EDIT_HOME_PIN_URL':
      return handleEditHomePinUrl(message.payload);
    case 'RENAME_TAB_ALIAS':
      return handleRenameTabAlias(message.payload);
    case 'GO_HOME':
      return handleGoHome(message.payload.homePinId, message.payload.windowId);
    case 'REOPEN_HOME_PIN':
      return handleReopenHomePin(
        message.payload.homePinId,
        message.payload.windowId,
      );
    case 'MOVE_TAB_TO_SPACE':
      return handleMoveTabToSpace(message.payload);
    case 'MOVE_TABS_TO_SPACE':
      return handleMoveTabsToSpace(message.payload);
    case 'MOVE_GROUP_TO_SPACE':
      return handleMoveGroupToSpace(message.payload);
    case 'EXPORT_SPACE_DATA':
      return handleExportSpaceData();
    case 'IMPORT_SPACE_DATA':
      return handleImportSpaceData(message.payload);
    case 'RESET_SPACE_DATA':
      return saveAndBroadcast(createDefaultState(), message.payload.windowId);
    case 'SWITCH_SPACE':
      return handleSwitchSpace(
        message.payload.spaceId,
        message.payload.windowId,
      );
    case 'SWITCH_SPACE_BY_INDEX':
      return handleSwitchSpaceByIndex(
        message.payload.index,
        message.payload.windowId ?? sender?.tab?.windowId,
      );
    case 'CREATE_SPACE':
      return handleCreateSpace(
        message.payload.name,
        message.payload.windowId,
        message.payload.icon,
      );
    case 'RENAME_SPACE':
      return saveAndBroadcast(
        renameSpace(
          await loadState(),
          message.payload.spaceId,
          message.payload.name,
        ),
        message.payload.windowId,
      );
    case 'UPDATE_SPACE':
      return saveAndBroadcast(
        updateSpaceDetails(await loadState(), message.payload.spaceId, {
          name: message.payload.name,
          icon: message.payload.icon,
        }),
        message.payload.windowId,
      );
    case 'DELETE_SPACE':
      return handleDeleteSpace(
        message.payload.spaceId,
        message.payload.windowId,
      );
    case 'REORDER_SPACES':
      return saveAndBroadcast(
        moveSpaceRelativeTo(
          await loadState(),
          message.payload.spaceId,
          message.payload.targetSpaceId,
          message.payload.position,
        ),
        message.payload.windowId,
      );
    case 'CREATE_GROUP':
      return handleCreateGroup(message.payload);
    case 'UPDATE_GROUP':
      return saveAndBroadcast(
        updateGroup(await loadState(), message.payload.groupId, {
          title: message.payload.title,
          collapsed: message.payload.collapsed,
          peek: message.payload.peek,
        }),
        message.payload.windowId,
      );
    case 'MOVE_TO_GROUP':
      return handleMoveToGroup(message.payload);
    case 'MOVE_MEMBERS_TO_GROUP':
      return handleMoveMembersToGroup(message.payload);
    case 'REMOVE_FROM_GROUP':
      return handleRemoveFromGroup(message.payload);
    case 'REMOVE_MEMBERS_FROM_GROUP':
      return handleRemoveMembersFromGroup(message.payload);
    case 'PIN_GROUP':
      return handlePinGroup(message.payload.groupId, message.payload.windowId);
    case 'UNPIN_GROUP':
      return handleUnpinGroup(
        message.payload.groupId,
        message.payload.windowId,
      );
    case 'OPEN_ALL_IN_GROUP':
      return handleOpenAllInGroup(
        message.payload.groupId,
        message.payload.windowId,
      );
    case 'CLOSE_GROUP':
      return handleCloseGroup(
        message.payload.groupId,
        message.payload.windowId,
      );
    case 'DELETE_GROUP':
      return handleDeleteGroup(
        message.payload.groupId,
        message.payload.windowId,
        message.payload.keepMembers,
      );
  }
}

chrome.runtime.onMessage.addListener((message: Message, sender, sendResponse) => {
  if (isMediaStateChangedMessage(message)) {
    handleMediaStateChanged(sender, message.payload.state);
    return false;
  }

  if (isRequestMessage(message)) {
    handleMessage(message, sender).then(sendResponse);
    return true;
  }

  if (isContentRequestMessage(message)) {
    handleContentMessage(message, sender).then(sendResponse);
    return true;
  }

  return false;
});

const broadcastSoon = () => {
  void broadcastPanelState();
};

// --- Cross-device sync (chrome.storage.sync) ---------------------------------
//
// The background service worker is the single sync writer. A single
// storage.onChanged listener mirrors logical changes (spaces, home pins,
// appearance prefs) up to chrome.storage.sync and pulls remote changes back
// down — last-write-wins. The ~12 saveState call sites are left untouched.

// Best-effort fast path to skip self-triggered work while applying a remote
// pull; the persisted lastSyncedHash is the durable loop guard.
let applyingRemoteSync = false;

async function pushLogicalState(
  record: SyncState,
  payload: SyncPayload,
  hash: string,
  updatedAt: number,
): Promise<void> {
  const result = await writeSync(payload, {
    deviceId: record.deviceId,
    updatedAt,
    hash,
  });

  await saveSyncState({
    ...record,
    logicalHash: hash,
    logicalUpdatedAt: updatedAt,
    lastSyncedHash: result.ok ? hash : record.lastSyncedHash,
  });
}

async function applyRemoteSync(
  remote: { payload: SyncPayload; meta: SyncMeta },
  prefs: Preferences,
  record: SyncState,
): Promise<void> {
  applyingRemoteSync = true;
  try {
    const localState = await loadState();
    const merged = mergeSyncIntoState(localState, remote.payload);
    const tabs = await chrome.tabs.query({});
    const reattachUntil = await getReattachDeadline();
    const reconciled = reconcileStateForTabs(
      merged,
      tabs,
      reattachUntil !== null && Date.now() <= reattachUntil,
    );
    const mergedPrefs = mergeSyncedPreferences(prefs, remote.payload);

    // Persist the bookkeeping BEFORE writing local state so any onChanged the
    // local writes trigger sees the updated lastSyncedHash and won't echo.
    const appliedHash = hashPayload(projectSyncable(reconciled, mergedPrefs));
    await saveSyncState({
      ...record,
      logicalHash: appliedHash,
      lastSyncedHash: appliedHash,
      logicalUpdatedAt: remote.meta.updatedAt,
    });

    await saveState(reconciled);
    await savePreferences(mergedPrefs);

    await broadcastPanelState();
    void broadcastLinkRoutingPolicies(reconciled);
  } finally {
    applyingRemoteSync = false;
  }
}

// Startup / opt-in reconcile: establish a baseline and converge local <-> sync.
// `optIn` is set when the user just turned sync on; it makes convergence
// pull-biased so a freshly onboarded device adopts the cloud instead of
// overwriting it (see decideSyncConvergence).
async function reconcileSync({ optIn = false } = {}): Promise<void> {
  const prefs = await loadPreferences();
  const record = await getSyncState();
  const state = await loadState();
  const payload = projectSyncable(state, prefs);
  const localHash = hashPayload(payload);

  const baseline: SyncState = {
    ...record,
    logicalHash: record.logicalHash ?? localHash,
  };

  if (!prefs.syncEnabled) {
    if (baseline.logicalHash !== record.logicalHash) {
      await saveSyncState(baseline);
    }
    return;
  }

  const remote = await readSync();
  // Only need the (slightly costlier) "is the cloud mid-propagation?" probe when
  // there's no readable remote — that's the sole case where we'd consider seeding.
  const remotePending = remote ? false : await hasStoredSyncData();

  const decision = decideSyncConvergence({
    optIn,
    localHash,
    deviceId: baseline.deviceId,
    logicalUpdatedAt: baseline.logicalUpdatedAt,
    remote: remote
      ? {
          hash: remote.meta.hash,
          deviceId: remote.meta.deviceId,
          updatedAt: remote.meta.updatedAt,
        }
      : null,
    remotePending,
    localSeedable: isSeedableProjection(payload),
    now: Date.now(),
  });

  switch (decision.kind) {
    case 'mark-synced':
      await saveSyncState({ ...baseline, lastSyncedHash: localHash });
      return;
    case 'pull':
      // `remote` is non-null whenever the rule returns 'pull'.
      await applyRemoteSync(remote!, prefs, baseline);
      return;
    case 'push':
      await pushLogicalState(baseline, payload, localHash, decision.updatedAt);
      return;
    case 'wait':
      // Cloud is mid-propagation or there's nothing to seed. Establish the local
      // baseline hash (so the next edit is detected) but write nothing remote;
      // the storage.onChanged listener will pull once the cloud data lands.
      if (baseline.logicalHash !== record.logicalHash) {
        await saveSyncState(baseline);
      }
      return;
  }
}

// Fired when local state/preferences change: push the logical projection up if
// it actually changed and sync is on.
async function handleLocalLogicalChange(): Promise<void> {
  if (applyingRemoteSync) return;

  const prefs = await loadPreferences();
  const record = await getSyncState();
  const state = await loadState();
  const payload = projectSyncable(state, prefs);
  const hash = hashPayload(payload);

  if (record.logicalHash === null) {
    // First observation — set the baseline without treating it as an edit.
    await saveSyncState({ ...record, logicalHash: hash });
    return;
  }

  if (record.logicalHash === hash) return; // tab churn / non-logical change

  // No cloud baseline yet: never blind-push, or this device could overwrite a
  // remote that simply hasn't propagated down yet (the new-device data loss).
  // Reconcile pull-first instead; it reads the cloud and decides safely. Don't
  // bump logicalUpdatedAt, so a later last-write-wins can't favour this edit.
  if (prefs.syncEnabled && record.lastSyncedHash === null) {
    await reconcileSync({ optIn: true });
    return;
  }

  const updatedAt = Date.now();
  const next: SyncState = {
    ...record,
    logicalHash: hash,
    logicalUpdatedAt: updatedAt,
  };

  if (prefs.syncEnabled && hash !== record.lastSyncedHash) {
    const result = await writeSync(payload, {
      deviceId: record.deviceId,
      updatedAt,
      hash,
    });
    if (result.ok) next.lastSyncedHash = hash;
  }

  await saveSyncState(next);
}

// Fired when another machine writes to chrome.storage.sync.
async function handleRemoteSyncChange(): Promise<void> {
  if (applyingRemoteSync) return;

  const prefs = await loadPreferences();
  if (!prefs.syncEnabled) return;

  const remote = await readSync();
  if (!remote) return;

  const record = await getSyncState();
  if (remote.meta.deviceId === record.deviceId) return; // our own write
  if (remote.meta.hash === record.lastSyncedHash) return; // already applied

  // No cloud baseline yet — adopt the incoming data rather than republishing
  // local over it. Guards the new-device case where local looks "newer" only
  // because it has never reconciled with the cloud.
  if (record.lastSyncedHash === null) {
    await applyRemoteSync(remote, prefs, record);
    return;
  }

  if (remote.meta.updatedAt < record.logicalUpdatedAt) {
    // Local is newer — republish so the other device converges.
    const state = await loadState();
    const payload = projectSyncable(state, prefs);
    await pushLogicalState(
      record,
      payload,
      hashPayload(payload),
      record.logicalUpdatedAt,
    );
    return;
  }

  await applyRemoteSync(remote, prefs, record);
}

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName === 'local') {
    const prefsChange = changes[PREFERENCES_KEY];
    if (prefsChange) {
      const before =
        (prefsChange.oldValue as Partial<Preferences> | undefined)
          ?.syncEnabled ?? false;
      const after =
        (prefsChange.newValue as Partial<Preferences> | undefined)
          ?.syncEnabled ?? false;
      if (!before && after) {
        // Sync was just turned on: pull the cloud version before any local edit
        // can race a blank projection up and clobber the synced set.
        void reconcileSync({ optIn: true });
        return;
      }
    }

    if (STORAGE_KEY in changes || PREFERENCES_KEY in changes) {
      void handleLocalLogicalChange();
    }
    return;
  }

  if (areaName === 'sync' && Object.keys(changes).some(isSyncStorageKey)) {
    void handleRemoteSyncChange();
  }
});

// Track each window's active tab in session storage (survives service-worker
// restarts) so a native close can tell whether the closed tab was the active
// one — the case where Chrome auto-jumps to another space.
function activeTabKey(windowId: number): string {
  return `activeTab:${windowId}`;
}

async function recordInitialActiveTabs(): Promise<void> {
  const activeTabs = await chrome.tabs.query({ active: true });
  const entries: Record<string, number> = {};

  for (const tab of activeTabs) {
    if (typeof tab.id === 'number' && typeof tab.windowId === 'number') {
      entries[activeTabKey(tab.windowId)] = tab.id;
    }
  }

  if (Object.keys(entries).length > 0) {
    await chrome.storage.session.set(entries);
  }
}

// --- Post-restart home-pin re-binding -------------------------------------
//
// A browser restart restores tabs with new ids, breaking home-pin bindings
// (which are keyed by tab id). For a short window after launch we re-bind pins
// to restored tabs by URL. This runs ONLY during that window so a tab the user
// deliberately opens later (e.g. cmd+t -> a pinned site's URL) is never claimed.
const REATTACH_WINDOW_MS = 15000;
const REATTACH_UNTIL_KEY = 'reattachUntil';

// Cached in memory and mirrored to session storage so a service-worker respawn
// mid-restore still honors the window (session storage clears on the next
// browser restart, when onStartup reopens it).
let reattachDeadline: number | null = null;
let reattachDeadlineLoaded = false;

async function openReattachWindow(): Promise<void> {
  reattachDeadline = Date.now() + REATTACH_WINDOW_MS;
  reattachDeadlineLoaded = true;
  await chrome.storage.session.set({ [REATTACH_UNTIL_KEY]: reattachDeadline });
}

async function closeReattachWindow(): Promise<void> {
  reattachDeadline = null;
  reattachDeadlineLoaded = true;
  await chrome.storage.session.remove(REATTACH_UNTIL_KEY);
}

async function getReattachDeadline(): Promise<number | null> {
  if (reattachDeadlineLoaded) return reattachDeadline;

  const stored = await chrome.storage.session.get(REATTACH_UNTIL_KEY);
  const value = stored[REATTACH_UNTIL_KEY];
  reattachDeadline = typeof value === 'number' ? value : null;
  reattachDeadlineLoaded = true;
  return reattachDeadline;
}

function hasLostHomePins(
  state: StoredStateV8,
  liveTabIds: Set<number>,
): boolean {
  return state.spaces.some((space) =>
    space.homePins.some(
      (pin) =>
        pin.instances.some((instance) => !liveTabIds.has(instance.tabId)),
    ),
  );
}

async function runStartupReattach(): Promise<void> {
  const deadline = await getReattachDeadline();
  if (deadline === null || Date.now() > deadline) return;

  const liveTabs = await chrome.tabs.query({});
  const state = await loadState();
  const reattached = reattachHomePinsToRestoredTabs(state, liveTabs);

  if (!statesEqual(state, reattached)) {
    await saveAndBroadcast(reattached);
  }

  // Close early once every pin is bound again, so the grab-window is near-zero
  // when the session restored cleanly.
  const liveTabIds = new Set(
    liveTabs
      .map((tab) => tab.id)
      .filter((tabId): tabId is number => typeof tabId === 'number'),
  );
  if (!hasLostHomePins(reattached, liveTabIds)) {
    await closeReattachWindow();
  }
}

// --- Loose-tab snapshot & restore ------------------------------------------
//
// See src/tabSnapshot.ts for what the snapshot is and why. This is the plumbing:
//
// - Capture: every tab event and state change schedules a throttled rebuild.
//   The full copy (with titles) lives in memory and session storage, where it
//   also tells onRemoved what a closed tab was; a title-less copy is written to
//   local storage, the only one that outlives the browser.
// - Restore: runs in short windows, during which captures are frozen so the
//   record being restored from isn't overwritten by the half-restored present.
//   A window opens when the worker finds no restore record in session storage
//   (a new browser session, or the extension was reloaded) and when a browser
//   window appears while closed windows are on record.
const TAB_SNAPSHOT_SESSION_KEY = 'tabSnapshotLive';
const LOOSE_RESTORE_SESSION_KEY = 'looseTabRestore';
const SNAPSHOT_THROTTLE_MS = 750;
/** How long a new browser session keeps matching restored tabs. */
const SESSION_RESTORE_WINDOW_MS = 15000;
/** How long a reappearing window keeps matching, mid-session. */
const WINDOW_RESTORE_WINDOW_MS = 5000;
/** A restore that has matched something ends once nothing new matches for this long. */
const RESTORE_QUIET_MS = 1500;
const RESTORE_POLL_MS = 500;

interface LooseRestoreSession extends RestoreProgress {
  until: number;
  active: boolean;
  /** A new browser session (restore everything) vs. a reappearing window. */
  fresh: boolean;
}

let liveSnapshot: TabSnapshot | null = null;
let persistedSnapshotJson: string | null = null;
let snapshotTimer: ReturnType<typeof setTimeout> | undefined;
let looseRestoreSettled = false;
let looseRestoreTimer: ReturnType<typeof setTimeout> | undefined;

function scheduleTabSnapshot(): void {
  if (snapshotTimer !== undefined) return;
  snapshotTimer = setTimeout(() => {
    snapshotTimer = undefined;
    void captureTabSnapshot();
  }, SNAPSHOT_THROTTLE_MS);
}

/** The current-session snapshot: memory, else the session-storage mirror. */
async function getLiveSnapshot(): Promise<TabSnapshot | null> {
  if (liveSnapshot) return liveSnapshot;

  try {
    const stored = await chrome.storage.session.get(TAB_SNAPSHOT_SESSION_KEY);
    const value = stored[TAB_SNAPSHOT_SESSION_KEY];
    return isTabSnapshot(value) ? value : null;
  } catch {
    return null;
  }
}

async function writeTabSnapshot(snapshot: TabSnapshot): Promise<void> {
  liveSnapshot = snapshot;
  await chrome.storage.session.set({ [TAB_SNAPSHOT_SESSION_KEY]: snapshot });

  const persisted = toPersistedSnapshot(snapshot);
  const json = JSON.stringify(persisted);
  if (json === persistedSnapshotJson) return;

  await chrome.storage.local.set({ [TAB_SNAPSHOT_KEY]: persisted });
  persistedSnapshotJson = json;
}

async function captureTabSnapshot(): Promise<void> {
  try {
    if (!(await settleLooseTabRestore())) return;

    const tabs = await chrome.tabs.query({});
    const state = await loadReconciledState(tabs);
    const previous = (await getLiveSnapshot()) ?? createEmptySnapshot();

    // A restore window may have opened while the queries above were in flight;
    // writing now would teach the snapshot the very tabs it is waiting for.
    if (!looseRestoreSettled) return;

    await writeTabSnapshot({
      ...buildTabSnapshot({ state, tabs, blankUrl: placeholderUrl() }),
      closedWindows: retireClosedWindows(previous, tabs).closedWindows,
    });
  } catch {
    // Best-effort: the next tab event schedules another capture.
  }
}

/**
 * Run a restore pass if one is due. Resolves to whether restoring has settled,
 * i.e. whether it is safe to capture a new snapshot. Shares the home-pin queue
 * so a pass never interleaves with the pin re-binding that runs alongside it.
 */
function settleLooseTabRestore(): Promise<boolean> {
  if (looseRestoreSettled) return Promise.resolve(true);
  return serializeHomePinInstanceMutation(runLooseTabRestorePass).catch(
    () => false,
  );
}

function scheduleLooseRestorePoll(): void {
  clearTimeout(looseRestoreTimer);
  looseRestoreTimer = setTimeout(() => {
    looseRestoreTimer = undefined;
    void settleLooseTabRestore();
  }, RESTORE_POLL_MS);
}

async function runLooseTabRestorePass(): Promise<boolean> {
  if (looseRestoreSettled) return true;

  const stored = await chrome.storage.session.get(LOOSE_RESTORE_SESSION_KEY);
  const record = stored[LOOSE_RESTORE_SESSION_KEY] as
    | LooseRestoreSession
    | undefined;
  if (record && !record.active) {
    looseRestoreSettled = true;
    return true;
  }

  // No record at all: session storage was cleared, so this is the first pass
  // of a new browser session (or of a reloaded extension, where every entry
  // turns out to be in place and the window closes straight away).
  const session: LooseRestoreSession = record ?? {
    ...EMPTY_RESTORE_PROGRESS,
    until: Date.now() + SESSION_RESTORE_WINDOW_MS,
    active: true,
    fresh: true,
  };

  let source: TabSnapshot | null;
  if (session.fresh) {
    const persisted = await chrome.storage.local.get(TAB_SNAPSHOT_KEY);
    const value = persisted[TAB_SNAPSHOT_KEY];
    source = isTabSnapshot(value) ? value : null;
  } else {
    source = await getLiveSnapshot();
  }
  if (!source) return finishLooseTabRestore(session, null);

  const view = restorableSnapshot(
    source,
    session.fresh ? 'all' : 'closed-windows',
  );
  if (view.tabs.length === 0) return finishLooseTabRestore(session, source);

  const tabs = await chrome.tabs.query({});
  const state = await loadState();
  const result = restoreTabsFromSnapshot(state, view, tabs, session, {
    blankUrl: placeholderUrl(),
    // Mid-session, the snapshot's own tabs are live and keep their bindings;
    // only tabs it has never seen can be a closed window coming back.
    excludeTabIds: session.fresh
      ? undefined
      : new Set(source.tabs.map((tab) => tab.tabId)),
  });

  if (result.state !== state) {
    await saveState(result.state);
    void broadcastPanelState();
  }

  const now = Date.now();
  const { healUntil } = result.progress;
  const matchedAny = Object.keys(result.progress.mapped).length > 0;
  const finished =
    now > session.until ||
    (now > healUntil &&
      (result.pending === 0 ||
        (matchedAny && now > healUntil + RESTORE_QUIET_MS)));

  const next: LooseRestoreSession = { ...session, ...result.progress };
  if (finished) return finishLooseTabRestore(next, source);

  await chrome.storage.session.set({ [LOOSE_RESTORE_SESSION_KEY]: next });
  scheduleLooseRestorePoll();
  return false;
}

async function finishLooseTabRestore(
  session: LooseRestoreSession,
  source: TabSnapshot | null,
): Promise<boolean> {
  const settled: LooseRestoreSession = {
    ...EMPTY_RESTORE_PROGRESS,
    until: 0,
    active: false,
    fresh: false,
  };
  await chrome.storage.session.set({ [LOOSE_RESTORE_SESSION_KEY]: settled });
  looseRestoreSettled = true;
  clearTimeout(looseRestoreTimer);
  looseRestoreTimer = undefined;

  // What the next capture builds on. A new session starts clean: whatever the
  // old snapshot held is either live again or was not restored. A reappearing
  // window only uses up the closed-window entries it matched.
  const base =
    session.fresh || !source
      ? createEmptySnapshot()
      : dropRestoredClosedTabs(source, session.mapped);
  liveSnapshot = base;
  await chrome.storage.session.set({ [TAB_SNAPSHOT_SESSION_KEY]: base });

  void captureTabSnapshot();
  return true;
}

// A browser window appeared. If closed windows are on record this may be one
// of them coming back (reopened from history, or macOS restoring the session
// when Chrome is clicked with no windows open), so freeze the snapshot and
// open a restore window for the tabs about to arrive.
async function openWindowRestoreIfNeeded(): Promise<void> {
  const stored = await chrome.storage.session.get(LOOSE_RESTORE_SESSION_KEY);
  const record = stored[LOOSE_RESTORE_SESSION_KEY] as
    | LooseRestoreSession
    | undefined;
  // No record or an active one: a restore is already due or under way.
  if (!record || record.active) return;

  const previous = await getLiveSnapshot();
  if (!previous) return;

  // Retire without capturing: tabs the snapshot hasn't seen yet must stay
  // unknown to it, since those are the ones the restore is looking for.
  const frozen = retireClosedWindows(previous, await chrome.tabs.query({}));
  if (frozen.closedWindows.length === 0) return;

  await writeTabSnapshot(frozen);
  const session: LooseRestoreSession = {
    ...EMPTY_RESTORE_PROGRESS,
    until: Date.now() + WINDOW_RESTORE_WINDOW_MS,
    active: true,
    fresh: false,
  };
  await chrome.storage.session.set({ [LOOSE_RESTORE_SESSION_KEY]: session });
  looseRestoreSettled = false;
}

// Re-bind home pins and loose tabs to restored tabs, one after the other on the
// shared queue so neither overwrites the other's save.
function runStartupRestore(): void {
  void serializeHomePinInstanceMutation(async () => {
    await runStartupReattach();
    await runLooseTabRestorePass();
  }).catch(() => {
    // Best-effort: the next tab event runs another pass.
  });
}

// A tab opened from a tab in an unpinned folder joins that folder, the way a
// link opened from a grouped tab stays in its group. Only real pages count:
// Chrome also names the active tab as the opener of a blank new tab (Cmd+T).
//
// A link-opened tab usually arrives with no url at all and gets it a moment
// later, so those wait here, keyed by tab id, for their first url to decide.
const tabsAwaitingOpenerUrl = new Map<number, number>();
const OPENER_WAIT_LIMIT = 50;

function noteTabOpener(tab: chrome.tabs.Tab): void {
  if (typeof tab.id !== 'number' || typeof tab.openerTabId !== 'number') return;

  const url = tab.pendingUrl || tab.url || '';
  if (isHttpUrl(url)) {
    void adoptOpenerFolder(tab.id, tab.openerTabId);
  } else if (url === '' || url === 'about:blank') {
    if (tabsAwaitingOpenerUrl.size >= OPENER_WAIT_LIMIT) {
      tabsAwaitingOpenerUrl.clear();
    }
    tabsAwaitingOpenerUrl.set(tab.id, tab.openerTabId);
  }
}

// The first url a waiting tab reports settles it either way.
function resolveTabOpener(tabId: number, url: string): void {
  const openerTabId = tabsAwaitingOpenerUrl.get(tabId);
  if (openerTabId === undefined) return;
  if (url === 'about:blank') return;

  tabsAwaitingOpenerUrl.delete(tabId);
  if (isHttpUrl(url)) void adoptOpenerFolder(tabId, openerTabId);
}

async function adoptOpenerFolder(
  tabId: number,
  openerTabId: number,
): Promise<void> {
  const openerKey = String(openerTabId);
  let adopted = false;
  await updateStoredState((state) => {
    const groupId = state.tabGroupMembership?.[openerKey];
    const spaceId = state.tabSpaces[openerKey];
    if (!groupId || !spaceId) return state;

    adopted = true;
    return setTabGroup(assignTabToSpace(state, tabId, spaceId), tabId, groupId);
  });

  if (adopted) await broadcastPanelState();
}

async function handleTabRemoved(
  removedTabId: number,
  windowId: number,
): Promise<void> {
  const key = activeTabKey(windowId);
  const stored = await chrome.storage.session.get(key);

  if (stored[key] === removedTabId) {
    await keepFocusInActiveSpace(windowId);
  }

  void broadcastPanelState();
}

// Chrome's Memory Saver discards a background tab by replacing it with a new
// id, surfaced here (not via onRemoved/onCreated). Without re-keying, the next
// reconcile would prune the stale id and re-park the replacement as a loose tab
// in the active space — the cause of pinned/other-space tabs "falling through"
// into the active space as unpinned tabs. Migrate every id-keyed binding to the
// new id so the tab stays in its own space with its pin/folder/alias intact.
async function handleTabReplaced(
  addedTabId: number,
  removedTabId: number,
): Promise<void> {
  await replaceMediaTab(removedTabId, addedTabId);

  const state = await loadState();
  const migrated = migrateTabId(state, removedTabId, addedTabId);

  if (migrated !== state) {
    await saveAndBroadcast(migrated);
    return;
  }

  void broadcastPanelState();
}

async function handleTabAttached(
  tabId: number,
  newWindowId: number,
): Promise<void> {
  const state = await loadState();
  let entry:
    | {
        pin: HomePin;
        spaceId: string;
        instance: HomePin['instances'][number];
      }
    | undefined;

  for (const space of state.spaces) {
    for (const pin of space.homePins) {
      const instance = pin.instances.find(
        (candidate) => candidate.tabId === tabId,
      );
      if (instance) {
        entry = { pin, spaceId: space.id, instance };
        break;
      }
    }
    if (entry) break;
  }

  if (!entry) {
    broadcastSoon();
    return;
  }

  let tab: chrome.tabs.Tab | undefined;
  try {
    tab = await chrome.tabs.get(tabId);
  } catch {
    // The next reconciliation will remove a tab that vanished mid-move.
  }

  const nextState = upsertHomePinInstance(
    state,
    entry.pin.id,
    {
      ...entry.instance,
      windowId: newWindowId,
      lastKnownUrl:
        tab?.url ?? tab?.pendingUrl ?? entry.instance.lastKnownUrl,
      lastKnownTitle: tab?.title ?? entry.instance.lastKnownTitle,
    },
    entry.spaceId,
  );
  await saveAndBroadcast(nextState, newWindowId);
}

async function rememberActivatedTab(
  tabId: number,
  windowId: number,
): Promise<void> {
  const allTabs = await chrome.tabs.query({});
  const activeTab = allTabs.find((tab) => tab.id === tabId);
  if (!activeTab || isPlaceholderTab(activeTab)) return;

  const state = await loadReconciledState(allTabs);
  const activeSpaceId = getActiveSpace(state, windowId).id;
  const tabSpaceId = spaceIdForTab(state, tabId);

  // Activating a tab from another space via Chrome's own UI should pull the side
  // panel over to that tab's space, so the panel always mirrors the live tab.
  const spaceChanged = tabSpaceId !== null && tabSpaceId !== activeSpaceId;
  let nextState = spaceChanged
    ? switchSpace(state, tabSpaceId, windowId)
    : state;

  nextState = rememberActiveTabIfInSpace(
    nextState,
    activeTab,
    getActiveSpace(nextState, windowId),
  );

  if (!statesEqual(state, nextState)) {
    await saveState(nextState);
    // The immediate broadcast in onActivated raced the save above; re-broadcast
    // so an open panel actually picks up the space switch.
    if (spaceChanged) await broadcastPanelState();
  }
}

function spaceIndexFromCommand(command: string): number | null {
  if (!command.startsWith(SWITCH_SPACE_COMMAND_PREFIX)) return null;

  const rawIndex = Number(command.slice(SWITCH_SPACE_COMMAND_PREFIX.length));
  if (!Number.isInteger(rawIndex) || rawIndex < 1 || rawIndex > 9) return null;

  return rawIndex - 1;
}

chrome.tabs.onActivated.addListener((activeInfo) => {
  void chrome.storage.session.set({
    [activeTabKey(activeInfo.windowId)]: activeInfo.tabId,
  });
  void rememberActivatedTab(activeInfo.tabId, activeInfo.windowId);
  void cleanupPlaceholders();
  void broadcastPanelState();
});
chrome.tabs.onAttached.addListener((tabId, attachInfo) => {
  void serializeHomePinInstanceMutation(() =>
    handleTabAttached(tabId, attachInfo.newWindowId),
  );
});
chrome.tabs.onCreated.addListener((tab) => {
  broadcastSoon();
  runStartupRestore();
  noteTabOpener(tab);
});
chrome.windows.onCreated.addListener(() => {
  void serializeHomePinInstanceMutation(openWindowRestoreIfNeeded)
    .catch(() => {
      // Best-effort: without a restore window the tabs just stay unmatched.
    })
    .then(runStartupRestore);
});
chrome.tabs.onMoved.addListener(broadcastSoon);
chrome.tabs.onRemoved.addListener((tabId, removeInfo) => {
  tabsAwaitingOpenerUrl.delete(tabId);
  void forgetMediaTab(tabId);
  if (removeInfo.isWindowClosing) {
    // The window's tabs are kept by the snapshot (it may be reopened whole),
    // not listed one by one as recently closed.
    void broadcastPanelState();
    return;
  }
  void recordClosedTab(tabId);
  void handleTabRemoved(tabId, removeInfo.windowId);
});
chrome.tabs.onReplaced.addListener((addedTabId, removedTabId) => {
  void handleTabReplaced(addedTabId, removedTabId);
});
chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  // A navigation invalidates the previous page's media report. A new document
  // reports on its own, but a same-document (SPA) navigation keeps the old
  // content script, which only re-reports on change — so ask it to, or a site
  // that keeps playing across pages (Spotify, YouTube Music) would drop out.
  if (changeInfo.url) {
    resolveTabOpener(tabId, changeInfo.url);
    void evictMediaTab(tabId).then((evicted) => {
      if (evicted) requestMediaReport(tabId);
    });
  }
  broadcastSoon();
  runStartupRestore();
});

// Open the side panel on its search field. `sidePanel.open` only works inside
// the shortcut's user gesture, so it has to be called before anything is
// awaited. A panel that is already open gets the broadcast; one that is only
// now loading reads the session-storage note when it mounts.
function handleSearchTabsCommand(tab?: chrome.tabs.Tab): void {
  const windowId = tab?.windowId;
  if (typeof windowId !== 'number') return;

  void chrome.sidePanel.open({ windowId }).catch(() => {
    // Older Chrome, or the gesture expired; the broadcast below still reaches
    // a panel that is already open.
  });
  void chrome.storage.session.set({
    [PENDING_SEARCH_FOCUS_KEY]: { windowId, at: Date.now() },
  });
  void chrome.runtime
    .sendMessage({ action: 'FOCUS_SEARCH', payload: { windowId } })
    .catch(() => {
      // No panel open yet.
    });
}

/** The space `offset` steps from the window's active one, wrapping around. */
function spaceAtOffset(
  state: StoredStateV8,
  windowId: number | null,
  offset: number,
): Space | null {
  const sortedSpaces = [...state.spaces].sort((a, b) => a.order - b.order);
  if (sortedSpaces.length < 2) return null;

  const activeSpaceId = getActiveSpace(state, windowId).id;
  const index = sortedSpaces.findIndex((space) => space.id === activeSpaceId);
  const count = sortedSpaces.length;
  return sortedSpaces[(((index + offset) % count) + count) % count];
}

async function handleSwitchSpaceByOffset(
  offset: number,
  windowId?: number | null,
): Promise<void> {
  const resolvedWindowId = await resolveWindowId(windowId);
  const state = await loadReconciledState(await chrome.tabs.query({}));
  const target = spaceAtOffset(state, resolvedWindowId, offset);
  if (target) await handleSwitchSpace(target.id, resolvedWindowId);
}

async function handleMoveTabBySpaceOffset(
  offset: number,
  tab?: chrome.tabs.Tab,
): Promise<void> {
  const commandTab = await getCommandTab(tab);
  if (typeof commandTab?.id !== 'number' || isPlaceholderTab(commandTab)) return;

  const windowId = commandTab.windowId ?? null;
  const state = await loadReconciledState(await chrome.tabs.query({}));
  const target = spaceAtOffset(state, windowId, offset);
  if (!target) return;

  const homePin = findHomePinByTabId(
    state,
    commandTab.id,
    getActiveSpace(state, windowId).id,
  );
  await handleMoveTabToSpace({
    spaceId: target.id,
    windowId,
    ...(homePin ? { homePinId: homePin.id } : { tabId: commandTab.id }),
  });
}

async function handleTogglePinCommand(tab?: chrome.tabs.Tab): Promise<void> {
  const commandTab = await getCommandTab(tab);
  if (typeof commandTab?.id !== 'number' || isPlaceholderTab(commandTab)) return;

  const windowId = commandTab.windowId ?? null;
  const state = await loadState();
  const homePin = findHomePinByTabId(
    state,
    commandTab.id,
    getActiveSpace(state, windowId).id,
  );

  // A shortcut is a fresh edit like any other: it supersedes a pending undo.
  await clearUndo();
  if (homePin) await handleRemoveHomePins([homePin.id], windowId);
  else await handleCreateHomePin(commandTab.id, windowId);
}

async function handleGoHomeCommand(tab?: chrome.tabs.Tab): Promise<void> {
  const commandTab = await getCommandTab(tab);
  if (typeof commandTab?.id !== 'number') return;

  const windowId = commandTab.windowId ?? null;
  const state = await loadState();
  const homePin = findHomePinByTabId(
    state,
    commandTab.id,
    getActiveSpace(state, windowId).id,
  );
  if (homePin) await handleGoHome(homePin.id, windowId);
}

chrome.commands.onCommand.addListener((command, tab) => {
  if (command === SEARCH_TABS_COMMAND) {
    handleSearchTabsCommand(tab);
    return;
  }

  const flashError = () => {
    void flashActionBadge(tab?.id, 'ERR', '#b91c1c');
  };

  if (command === COPY_CURRENT_URL_COMMAND) {
    void handleCopyCurrentUrlCommand(tab).catch(flashError);
    return;
  }

  const spaceIndex = spaceIndexFromCommand(command);
  if (spaceIndex !== null) {
    void handleSwitchSpaceByIndex(spaceIndex, tab?.windowId).catch(flashError);
    return;
  }

  switch (command) {
    case NEXT_SPACE_COMMAND:
      void handleSwitchSpaceByOffset(1, tab?.windowId).catch(flashError);
      break;
    case PREVIOUS_SPACE_COMMAND:
      void handleSwitchSpaceByOffset(-1, tab?.windowId).catch(flashError);
      break;
    case MOVE_TAB_TO_NEXT_SPACE_COMMAND:
      void handleMoveTabBySpaceOffset(1, tab).catch(flashError);
      break;
    case MOVE_TAB_TO_PREVIOUS_SPACE_COMMAND:
      void handleMoveTabBySpaceOffset(-1, tab).catch(flashError);
      break;
    case TOGGLE_PIN_COMMAND:
      void handleTogglePinCommand(tab).catch(flashError);
      break;
    case GO_HOME_COMMAND:
      void handleGoHomeCommand(tab).catch(flashError);
      break;
  }
});

// Manifest content scripts only auto-inject on navigation, so tabs open before
// an install/update/reload keep running the old (or orphaned) script and never
// report media. Re-inject into existing web tabs; the content script tears down
// any prior instance of itself, so this is safe even where one already runs. The
// main-world media bridge is re-injected too so it captures any MediaSession
// handlers the page registers from now on (handlers registered before this runs
// are missed until the page registers them again or reloads).
async function injectContentScriptIntoOpenTabs(): Promise<void> {
  let tabs: chrome.tabs.Tab[];
  try {
    tabs = await chrome.tabs.query({ url: ['http://*/*', 'https://*/*'] });
  } catch {
    return;
  }

  await Promise.all(
    tabs.map(async (tab) => {
      if (typeof tab.id !== 'number') return;
      const tabId = tab.id;
      try {
        await chrome.scripting.executeScript({
          target: { tabId },
          files: ['mediaBridge.js'],
          world: 'MAIN',
        });
      } catch {
        // Restricted pages reject injection; the bridge is best-effort here.
      }
      try {
        await chrome.scripting.executeScript({
          target: { tabId },
          files: ['contentScript.js'],
        });
      } catch {
        // Restricted pages (Web Store, PDFs, discarded tabs) reject injection.
      }
    }),
  );
}

chrome.runtime.onStartup.addListener(() => {
  void recordInitialActiveTabs();
  void reconcileSync();
  void injectContentScriptIntoOpenTabs();
  void (async () => {
    await openReattachWindow();
    runStartupRestore();
  })();
  broadcastSoon();
});
chrome.runtime.onInstalled.addListener(() => {
  void recordInitialActiveTabs();
  void reconcileSync();
  void injectContentScriptIntoOpenTabs();
  broadcastSoon();
});

// Reconcile once whenever the service worker wakes (idempotent + diff-guarded),
// since onStartup only fires on browser launch.
void reconcileSync();

// Likewise for the loose-tab restore: the first wake of a browser session may
// not be onStartup, and a wake in the middle of a restore window resumes it.
void settleLooseTabRestore();

chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
