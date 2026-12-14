<script lang="ts">
  import { tick } from 'svelte';
  import { get } from 'svelte/store';
  import {
    PENDING_SEARCH_FOCUS_KEY,
    UNDO_PRESERVING_ACTIONS,
    type BroadcastMessage,
    type ExportSpaceDataResponse,
    type RequestMessage,
  } from '../messaging';
  import { getFaviconUrl } from '../lib/url';
  import { tabMatchesQuery } from '../panelState';
  import { formatShortAge } from '../recentlyClosed';
  import { searchEntryMatchesQuery } from '../searchIndex';
  import {
    DEFAULT_DENSITY,
    DEFAULT_PREFERENCES,
    DEFAULT_TAB_TITLE_FONT_SIZE,
    DEFAULT_THEME,
    type DensityPreference,
    type ThemePreference,
    clampCloseAllRestoreSeconds,
    clampTabTitleFontSize,
    loadPreferences,
    savePreferences,
  } from '../preferences';
  import {
    DEFAULT_SPACE_ID,
    type MediaCommand,
    type PanelGroup,
    type PanelState,
    type PanelTab,
    type SearchEntry,
    type SectionUnitRef,
    type SpaceIcon,
  } from '../types';
  import { mergeSection, type SectionEntry } from './sectionOrder';
  import { visibleGroupTabs } from '../lib/folderView';
  import { confirmDialog, dialogRequest, promptDialog } from './dialog';
  import type { DragMember, DragState } from './dragState';
  import ContextMenu, {
    type ContextMenuItem,
  } from './components/ContextMenu.svelte';
  import DragPreview from './components/DragPreview.svelte';
  import DialogHost from './components/DialogHost.svelte';
  import DownloadsFan from './components/DownloadsFan.svelte';
  import Header from './components/Header.svelte';
  import PlayerBar from './components/PlayerBar.svelte';
  import SettingsDialog from './components/SettingsDialog.svelte';
  import SpaceDock from './components/SpaceDock.svelte';
  import TabList from './components/TabList.svelte';
  import UndoToast from './components/UndoToast.svelte';

  const EMPTY_PANEL_STATE: PanelState = {
    windowId: null,
    activeTabId: null,
    activeSpaceId: DEFAULT_SPACE_ID,
    spaces: [{ id: DEFAULT_SPACE_ID, name: 'Default', icon: 'circle', order: 0 }],
    homePins: [],
    pinnedGroups: [],
    unpinnedGroups: [],
    ungroupedTabs: [],
    activeMedia: null,
    mediaSources: [],
    mediaSourcePinned: false,
    recentlyClosed: [],
  };

  let panelState = $state<PanelState>(EMPTY_PANEL_STATE);
  let panelWindowId = $state<number | null>(null);
  let panelWindowResolved = false;
  let searchQuery = $state('');
  let searchOpen = $state(false);
  // Multi-selection: `selectedKeys` are all highlighted rows; `selectionAnchor`
  // is the keyboard cursor and the anchor for shift-range selection. The set is
  // always reassigned (never mutated in place) so Svelte tracks the change.
  let selectedKeys = $state<Set<string>>(new Set());
  let selectionAnchor = $state<string | null>(null);
  // Tracks the last active tab so the selection can follow it when it changes
  // (e.g. a new tab opened via Cmd+T) without resetting arrow-key navigation.
  let lastActiveTabId: number | null = null;
  let errorMessage = $state<string | null>(null);
  let contextMenu = $state<
    | { kind: 'tab'; tab: PanelTab; x: number; y: number }
    | { kind: 'folder'; group: PanelGroup; x: number; y: number }
    | { kind: 'recent'; x: number; y: number }
    | null
  >(null);

  // Search reaches past this list: everything in other spaces and windows,
  // fetched while the search field is open and filtered here as you type.
  let searchIndex = $state<SearchEntry[]>([]);
  // Bumped to put the cursor in the search field (see Header).
  let searchFocusSignal = $state(0);
  const ELSEWHERE_RESULT_LIMIT = 30;

  // Other windows a tab can be moved to, loaded each time a row's menu opens.
  interface WindowTarget {
    id: number;
    label: string;
    tabCount: number;
  }
  let windowTargets = $state<WindowTarget[]>([]);

  // The "Undo" prompt shown after a destructive edit. The background holds the
  // state to roll back to; this is only the offer, withdrawn after a few
  // seconds or as soon as another edit makes the rollback unsafe.
  const UNDO_TOAST_MS = 8000;
  let undoToast = $state<{ message: string } | null>(null);
  let undoTimer: ReturnType<typeof setTimeout> | undefined;
  let settingsOpen = $state(false);
  let settingsBusy = $state(false);
  let settingsStatus = $state<string | null>(null);
  let settingsError = $state<string | null>(null);

  // "Close all" defers the actual tab close: matching tabs are hidden from the
  // panel for a grace period during which they can be restored, then closed.
  let pendingCloseTabIds = $state<Set<number>>(new Set());
  let pendingCloseTimer: ReturnType<typeof setTimeout> | undefined;
  // When "Close all" hides the active tab, we move focus off it immediately and
  // remember it here so an explicit Restore can re-activate it. null when the
  // active tab wasn't among those hidden.
  let closeAllRestoreActiveTabId: number | null = null;
  let copiedKey = $state<string | null>(null);
  let copiedTimer: ReturnType<typeof setTimeout> | undefined;
  let tabTitleFontSize = $state(DEFAULT_TAB_TITLE_FONT_SIZE);
  let theme = $state<ThemePreference>(DEFAULT_THEME);
  let density = $state<DensityPreference>(DEFAULT_DENSITY);
  let syncEnabled = $state(DEFAULT_PREFERENCES.syncEnabled);
  let closeAllRestoreSeconds = $state(
    DEFAULT_PREFERENCES.closeAllRestoreSeconds,
  );
  const closeAllRestoreMs = $derived(closeAllRestoreSeconds * 1000);
  let closeAllHoldToConfirm = $state(
    DEFAULT_PREFERENCES.closeAllHoldToConfirm,
  );
  let enableVideoPreview = $state(DEFAULT_PREFERENCES.enableVideoPreview);
  // Tabs whose video the user chose to mirror in the player bar. Kept per tab
  // (and here, since the bar unmounts whenever nothing has media) so the mirror
  // doesn't follow the bar onto a different source. Always reassigned, never
  // mutated in place, so Svelte tracks the change.
  let mirroredTabIds = $state<Set<number>>(new Set());
  let showPlayerControls = $state(DEFAULT_PREFERENCES.showPlayerControls);
  let mediaDebugLogging = $state(DEFAULT_PREFERENCES.mediaDebugLogging);

  const filteredHomePins = $derived(
    panelState.homePins.filter((tab) => tabMatchesQuery(tab, searchQuery)),
  );

  // A group's title matching the query reveals all its tabs; otherwise only
  // matching tabs show. Empty groups are dropped from the filtered view.
  function filterGroupForSearch(group: PanelGroup): PanelGroup {
    const groupMatches = group.title
      .toLowerCase()
      .includes(searchQuery.trim().toLowerCase());
    const tabs = groupMatches
      ? group.tabs
      : group.tabs.filter((tab) =>
          tabMatchesQuery(tab, searchQuery, group.title),
        );
    return { ...group, tabs };
  }

  const filteredPinnedGroups = $derived(
    panelState.pinnedGroups
      .map(filterGroupForSearch)
      .filter((group) => group.tabs.length > 0),
  );

  const filteredUnpinnedGroups = $derived(
    panelState.unpinnedGroups
      .map(filterGroupForSearch)
      .filter((group) => group.tabs.length > 0),
  );

  const filteredUngroupedTabs = $derived(
    panelState.ungroupedTabs.filter(
      (tab) =>
        tabMatchesQuery(tab, searchQuery) &&
        !(tab.tabId !== null && pendingCloseTabIds.has(tab.tabId)),
    ),
  );

  // Folders and loose rows interleave within a section by their shared order.
  const pinnedEntries = $derived(
    mergeSection(filteredHomePins, filteredPinnedGroups),
  );
  const unpinnedEntries = $derived(
    mergeSection(filteredUngroupedTabs, filteredUnpinnedGroups),
  );

  function entryTabs(entry: SectionEntry): PanelTab[] {
    if (entry.kind === 'row') return [entry.tab];
    return visibleGroupTabs(entry.group);
  }

  // Open loose tabs currently shown below the separator — what "Close all" acts
  // on (and the count it advertises).
  const closeAllTabIds = $derived(
    filteredUngroupedTabs
      .map((tab) => tab.tabId)
      .filter((tabId): tabId is number => tabId !== null),
  );

  // DOM order for keyboard navigation and range selection: the interleaved
  // pinned section (folders + loose pins), then the interleaved unpinned section.
  const visibleTabs = $derived([
    ...pinnedEntries.flatMap(entryTabs),
    ...unpinnedEntries.flatMap(entryTabs),
  ]);

  const isSearching = $derived(searchOpen || searchQuery.trim().length > 0);

  const elsewhereResults = $derived(
    searchQuery.trim()
      ? searchIndex
          .filter((entry) => searchEntryMatchesQuery(entry, searchQuery))
          .slice(0, ELSEWHERE_RESULT_LIMIT)
      : [],
  );

  // Everything the arrow keys can land on, top to bottom: this list's rows,
  // then the search hits from elsewhere.
  const navKeys = $derived([
    ...visibleTabs.map((tab) => tab.key),
    ...elsewhereResults.map((entry) => entry.key),
  ]);

  const activeSpace = $derived(
    panelState.spaces.find((space) => space.id === panelState.activeSpaceId) ??
      panelState.spaces[0],
  );

  // The moving end of a Shift+Arrow range (the anchor is the fixed end). Null
  // whenever the selection was last set some other way.
  let rangeCursor: string | null = null;

  function selectSingle(key: string) {
    selectedKeys = new Set([key]);
    selectionAnchor = key;
    rangeCursor = null;
  }

  function clearSelection() {
    selectedKeys = new Set();
    selectionAnchor = null;
    rangeCursor = null;
  }

  $effect(() => {
    const activeId = panelState.activeTabId;

    // The user re-activated (via Chrome's tab strip) a tab that's mid-close — it
    // is still live, so cancel the deferred close and let those tabs reappear.
    // Gated on an actual change so the tab already active at "Close all" time
    // doesn't immediately rescue itself.
    if (
      activeId !== lastActiveTabId &&
      activeId !== null &&
      pendingCloseTabIds.has(activeId)
    ) {
      lastActiveTabId = activeId;
      restoreClosedTabs(false);
      return;
    }

    if (navKeys.length === 0) {
      if (selectedKeys.size > 0) selectedKeys = new Set();
      if (selectionAnchor !== null) selectionAnchor = null;
      lastActiveTabId = panelState.activeTabId;
      return;
    }

    const activeTab = visibleTabs.find((tab) => tab.tabId === panelState.activeTabId);

    // When the active tab changes (e.g. opening a new tab), move the selection
    // to it so the highlight doesn't linger on the previously selected row.
    if (panelState.activeTabId !== lastActiveTabId) {
      lastActiveTabId = panelState.activeTabId;
      if (activeTab) {
        selectSingle(activeTab.key);
        return;
      }
    }

    // Drop any selected keys whose rows are no longer visible.
    const visibleKeys = new Set(navKeys);
    const pruned = [...selectedKeys].filter((key) => visibleKeys.has(key));
    if (pruned.length !== selectedKeys.size) {
      selectedKeys = new Set(pruned);
    }

    if (selectedKeys.size === 0) {
      selectSingle(activeTab?.key ?? navKeys[0]);
    } else if (selectionAnchor === null || !visibleKeys.has(selectionAnchor)) {
      selectionAnchor =
        activeTab && selectedKeys.has(activeTab.key)
          ? activeTab.key
          : [...selectedKeys][0];
    }
  });

  // Typing a query highlights its first hit, so Enter opens it straight away.
  // Keyed on the query alone: a refresh mid-search must not yank the highlight
  // back to the top.
  let lastHighlightedQuery = '';
  $effect(() => {
    const query = searchQuery.trim();
    const first = navKeys[0];
    if (query === lastHighlightedQuery) return;
    lastHighlightedQuery = query;
    if (query && first) selectSingle(first);
  });

  async function refreshSearchIndex() {
    try {
      const entries = await sendRawMessage<SearchEntry[]>({
        action: 'GET_SEARCH_INDEX',
        payload: {},
      });
      if (Array.isArray(entries)) searchIndex = entries;
    } catch {
      // Search still covers this list; the wider results just stay as they were.
    }
  }

  $effect(() => {
    if (isSearching) void refreshSearchIndex();
    else if (searchIndex.length > 0) searchIndex = [];
  });

  function focusSearch() {
    searchFocusSignal += 1;
  }

  function showUndoToast(message: string) {
    clearTimeout(undoTimer);
    undoToast = { message };
    undoTimer = setTimeout(() => {
      undoToast = null;
    }, UNDO_TOAST_MS);
  }

  function dismissUndoToast() {
    clearTimeout(undoTimer);
    undoTimer = undefined;
    undoToast = null;
  }

  $effect(() => () => clearTimeout(undoTimer));

  // Mirrors the background: a request that counts as a fresh edit drops the
  // pending undo there, so the offer has to go at the same moment here.
  function noteOutgoingRequest(message: RequestMessage) {
    if (message.action !== 'UNDO' && !UNDO_PRESERVING_ACTIONS.has(message.action)) {
      dismissUndoToast();
    }
  }

  async function resolvePanelWindowId(): Promise<number | null> {
    if (panelWindowResolved) return panelWindowId;

    try {
      const currentWindow = await chrome.windows.getCurrent();
      panelWindowId = currentWindow.id ?? null;
    } catch {
      panelWindowId = panelState.windowId;
    }

    panelWindowResolved = true;
    return panelWindowId;
  }

  function scopeMessageToWindow(
    message: RequestMessage,
    windowId: number | null,
  ): RequestMessage {
    return {
      ...message,
      payload: {
        ...message.payload,
        windowId,
      },
    } as RequestMessage;
  }

  async function sendMessage(message: RequestMessage): Promise<PanelState | null> {
    try {
      errorMessage = null;
      noteOutgoingRequest(message);
      const windowId = await resolvePanelWindowId();
      const nextState = await chrome.runtime.sendMessage(
        scopeMessageToWindow(message, windowId),
      );
      if (nextState) panelState = nextState;
      return nextState;
    } catch (error) {
      errorMessage =
        error instanceof Error ? error.message : 'Unable to update tabs';
      return null;
    }
  }

  async function sendRawMessage<T>(message: RequestMessage): Promise<T> {
    noteOutgoingRequest(message);
    const windowId = await resolvePanelWindowId();
    return chrome.runtime.sendMessage(scopeMessageToWindow(message, windowId));
  }

  async function refreshPanelState() {
    await sendMessage({ action: 'GET_PANEL_STATE', payload: {} });
  }

  // Media controls run through the content script's handle in the extension's
  // isolated world (see ContentScriptHandle in src/contentScript.ts), so they
  // act on the same media the tab reported rather than re-deriving it here. We
  // reach the handle with executeScript, not a message, so the click's user
  // activation carries into the page: play() and requestPictureInPicture() can
  // need it. The *InPage functions are serialized into the tab, so each must
  // stay self-contained.
  type ContentScriptMediaHandle = {
    runMediaCommand?: (command: MediaCommand) => boolean;
    setMediaVolume?: (volume: number, muted: boolean) => boolean;
    pictureInPictureTarget?: () => HTMLVideoElement | null;
  };

  // Toggles native picture-in-picture for the tab's main video.
  function requestPictureInPictureInPage(): void {
    try {
      if (document.pictureInPictureElement) {
        void document.exitPictureInPicture();
        return;
      }

      const handle = (
        window as unknown as { __fantabContentScript?: ContentScriptMediaHandle }
      ).__fantabContentScript;
      const target = handle?.pictureInPictureTarget?.();
      if (!target || typeof target.requestPictureInPicture !== 'function') return;

      // Hulu/Disney+ set disablePictureInPicture on their main player, which
      // blocks the request (and previously made us fall back to a promo video).
      // The property is writable, so clear it before requesting.
      target.disablePictureInPicture = false;
      void target.requestPictureInPicture().catch((error) => {
        console.warn('[fantab] picture-in-picture request failed', error);
      });
    } catch (error) {
      console.warn('[fantab] picture-in-picture toggle failed', error);
    }
  }

  function runMediaCommandInPage(command: MediaCommand): boolean {
    const handle = (
      window as unknown as { __fantabContentScript?: ContentScriptMediaHandle }
    ).__fantabContentScript;
    return handle?.runMediaCommand?.(command) ?? false;
  }

  function setMediaVolumeInPage(volume: number, muted: boolean): boolean {
    const handle = (
      window as unknown as { __fantabContentScript?: ContentScriptMediaHandle }
    ).__fantabContentScript;
    return handle?.setMediaVolume?.(volume, muted) ?? false;
  }

  // Top frame only: that's where media is detected, and it keeps a promo video
  // in another frame from racing for the single PiP slot.
  function runInTab<Args extends unknown[]>(
    tabId: number,
    func: (...args: Args) => unknown,
    args: Args,
    failureMessage: string,
  ): void {
    chrome.scripting
      .executeScript({ target: { tabId }, func, args })
      .catch((error: unknown) => {
        errorMessage = error instanceof Error ? error.message : failureMessage;
      });
  }

  function togglePictureInPicture(tabId: number): void {
    // Inject synchronously from the click; routing through the background
    // would drop the user activation requestPictureInPicture() requires.
    runInTab(
      tabId,
      requestPictureInPictureInPage,
      [],
      'Unable to open picture-in-picture',
    );
  }

  function runMediaCommand(tabId: number, command: MediaCommand): void {
    runInTab(tabId, runMediaCommandInPage, [command], 'Unable to control media');
  }

  function toggleTabPlayback(tabId: number, playing: boolean): void {
    runMediaCommand(tabId, playing ? 'pause' : 'play');
  }

  function toggleMediaPlayback(): void {
    const media = panelState.activeMedia;
    if (media) toggleTabPlayback(media.tabId, media.isPlaying);
  }

  function selectMediaSource(tabId: number | null): void {
    void sendMessage({ action: 'SELECT_MEDIA_SOURCE', payload: { tabId } });
  }

  function toggleMediaMirror(): void {
    const tabId = panelState.activeMedia?.tabId;
    if (typeof tabId !== 'number') return;

    const next = new Set(mirroredTabIds);
    if (!next.delete(tabId)) next.add(tabId);
    mirroredTabIds = next;
  }

  function mediaNext(): void {
    const tabId = panelState.activeMedia?.tabId;
    if (typeof tabId === 'number') runMediaCommand(tabId, 'nexttrack');
  }

  function mediaPrev(): void {
    const tabId = panelState.activeMedia?.tabId;
    if (typeof tabId === 'number') runMediaCommand(tabId, 'previoustrack');
  }

  // Volume drags fire rapidly; throttle the injections (with a trailing call so
  // the final position always lands).
  let volumeThrottleTimer: ReturnType<typeof setTimeout> | undefined;
  let pendingVolume: { volume: number; muted: boolean } | null = null;

  function setMediaVolume(volume: number, muted: boolean): void {
    pendingVolume = { volume, muted };
    if (volumeThrottleTimer !== undefined) return;

    const flush = () => {
      const tabId = panelState.activeMedia?.tabId;
      if (!pendingVolume || typeof tabId !== 'number') {
        pendingVolume = null;
        volumeThrottleTimer = undefined;
        return;
      }
      const { volume: nextVolume, muted: nextMuted } = pendingVolume;
      pendingVolume = null;
      runInTab(
        tabId,
        setMediaVolumeInPage,
        [nextVolume, nextMuted],
        'Unable to control media',
      );
      volumeThrottleTimer = setTimeout(flush, 100);
    };
    flush();
  }

  function findTabByKey(key: string | null): PanelTab | undefined {
    if (!key) return undefined;
    return visibleTabs.find((tab) => tab.key === key);
  }

  async function activateTab(tab: PanelTab) {
    selectSingle(tab.key);

    if (tab.isOpen && tab.tabId !== null) {
      await sendMessage({
        action: 'ACTIVATE_TAB',
        payload: { tabId: tab.tabId },
      });
      return;
    }

    if (tab.homePinId) {
      await sendMessage({
        action: 'REOPEN_HOME_PIN',
        payload: { homePinId: tab.homePinId },
      });
    }
  }

  // A search hit outside this list. A live tab is focused where it is (its
  // window comes forward and switches to its space). A pin that isn't open in
  // this window is opened here, after switching to the space it belongs to.
  async function activateElsewhere(entry: SearchEntry) {
    searchQuery = '';
    searchOpen = false;
    clearSelection();

    if (entry.tabId !== null) {
      await sendMessage({ action: 'FOCUS_TAB', payload: { tabId: entry.tabId } });
      return;
    }

    if (entry.homePinId) {
      await sendMessage({
        action: 'SWITCH_SPACE',
        payload: { spaceId: entry.spaceId },
      });
      await sendMessage({
        action: 'REOPEN_HOME_PIN',
        payload: { homePinId: entry.homePinId },
      });
    }
  }

  async function undoLastEdit() {
    dismissUndoToast();
    await sendMessage({ action: 'UNDO', payload: {} });
  }

  async function reopenClosedTab(id?: string) {
    await sendMessage({ action: 'REOPEN_CLOSED_TAB', payload: { id } });
  }

  // Pull an existing tab (e.g. the downloads page opened in another space) into
  // the current space before focusing it, so activating it doesn't drag the
  // panel over to that tab's old space. Reassigning to the current space is a
  // no-op when it already lives here.
  async function revealTabInActiveSpace(tabId: number) {
    await sendMessage({
      action: 'MOVE_TAB_TO_SPACE',
      payload: { spaceId: panelState.activeSpaceId, tabId },
    });
    await sendMessage({ action: 'ACTIVATE_TAB', payload: { tabId } });
  }

  async function renameTab(tab: PanelTab, alias: string) {
    await sendMessage({
      action: 'RENAME_TAB_ALIAS',
      payload: {
        tabId: tab.tabId ?? undefined,
        homePinId: tab.homePinId ?? undefined,
        alias,
      },
    });
  }

  // A selection containing any home pins becomes a pinned group; an all-live-tab
  // selection becomes an ephemeral unpinned group.
  async function createGroup(tabIds: number[], homePinIds: string[]) {
    if (tabIds.length === 0 && homePinIds.length === 0) return;

    const result = await promptDialog({
      title: 'New folder',
      label: 'Folder name',
      value: 'New Folder',
      confirmLabel: 'Create',
    });
    if (result === null) return;

    clearSelection();
    await sendMessage({
      action: 'CREATE_GROUP',
      payload: {
        tabIds,
        homePinIds,
        title: result.trim() || 'New Folder',
      },
    });
  }

  function collapseSidebar() {
    window.close();
  }

  async function copyToClipboard(text: string) {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      errorMessage = 'Unable to copy to clipboard';
    }
  }

  async function editHomePinUrl(tab: PanelTab) {
    if (!tab.homePinId) return;

    const current = tab.homeUrl ?? tab.url;
    const result = await promptDialog({
      title: 'Edit home URL',
      label: 'Home URL',
      value: current,
      placeholder: 'https://example.com',
      confirmLabel: 'Save',
    });
    if (result === null) return;

    const next = result.trim();
    if (!next || next === current) return;

    await sendMessage({
      action: 'EDIT_HOME_PIN_URL',
      payload: { homePinId: tab.homePinId, homeUrl: next },
    });
  }

  async function renameViaDialog(tab: PanelTab) {
    const result = await promptDialog({
      title: 'Rename',
      label: 'Display name',
      value: tab.displayName,
      confirmLabel: 'Save',
    });
    if (result === null) return;

    const next = result.trim();
    if (!next || next === tab.displayName) return;
    void renameTab(tab, next);
  }

  function selectRow(tab: PanelTab, mods: { toggle: boolean; range: boolean }) {
    if (mods.range && selectionAnchor) {
      selectRange(selectionAnchor, tab.key);
      return;
    }

    if (mods.toggle) {
      const next = new Set(selectedKeys);
      if (next.has(tab.key)) next.delete(tab.key);
      else next.add(tab.key);
      selectedKeys = next;
      selectionAnchor = tab.key;
      return;
    }

    selectSingle(tab.key);
  }

  function selectRange(fromKey: string, toKey: string) {
    const keys = visibleTabs.map((tab) => tab.key);
    const from = keys.indexOf(fromKey);
    const to = keys.indexOf(toKey);
    if (from === -1 || to === -1) {
      selectSingle(toKey);
      return;
    }

    const [lo, hi] = from <= to ? [from, to] : [to, from];
    selectedKeys = new Set(keys.slice(lo, hi + 1));
    // Keep the anchor so further shift-clicks extend from the same origin.
  }

  function openContextMenu(tab: PanelTab, x: number, y: number) {
    // Right-clicking a row outside the current multi-selection collapses to it;
    // right-clicking inside the selection keeps it so bulk actions apply.
    if (!selectedKeys.has(tab.key)) {
      selectSingle(tab.key);
    }
    contextMenu = { kind: 'tab', tab, x, y };
    void loadWindowTargets();
  }

  // The other windows of this profile (same incognito mode: Chrome won't move
  // a tab across that line), labelled by the tab in front.
  async function loadWindowTargets() {
    try {
      const currentId = await resolvePanelWindowId();
      const windows = await chrome.windows.getAll({
        populate: true,
        windowTypes: ['normal'],
      });
      const incognito =
        windows.find((candidate) => candidate.id === currentId)?.incognito ??
        false;

      windowTargets = windows
        .filter(
          (candidate): candidate is chrome.windows.Window & { id: number } =>
            typeof candidate.id === 'number' &&
            candidate.id !== currentId &&
            candidate.incognito === incognito,
        )
        .map((candidate) => {
          const tabs = candidate.tabs ?? [];
          const front = tabs.find((tab) => tab.active);
          return {
            id: candidate.id,
            label: front?.title || front?.url || 'Window',
            tabCount: tabs.length,
          };
        });
    } catch {
      windowTargets = [];
    }
  }

  function openRecentlyClosedMenu(x: number, y: number) {
    contextMenu = { kind: 'recent', x, y };
  }

  function safeFaviconUrl(pageUrl: string): string {
    try {
      return getFaviconUrl(pageUrl);
    } catch {
      return '';
    }
  }

  function recentlyClosedMenuItems(): ContextMenuItem[] {
    const now = Date.now();
    return [
      ...panelState.recentlyClosed.map(
        (entry): ContextMenuItem => ({
          type: 'action',
          label: entry.title,
          faviconUrl: safeFaviconUrl(entry.url),
          hint: formatShortAge(entry.closedAt, now),
          onSelect: () => void reopenClosedTab(entry.id),
        }),
      ),
      { type: 'separator' },
      {
        type: 'action',
        label: 'Clear list',
        onSelect: () =>
          void sendMessage({ action: 'CLEAR_RECENTLY_CLOSED', payload: {} }),
      },
    ];
  }

  function openGroupContextMenu(group: PanelGroup, x: number, y: number) {
    contextMenu = { kind: 'folder', group, x, y };
  }

  function closeContextMenu() {
    contextMenu = null;
  }

  async function renameFolder(group: PanelGroup) {
    const result = await promptDialog({
      title: 'Rename folder',
      label: 'Folder name',
      value: group.title,
      confirmLabel: 'Save',
    });
    if (result === null) return;

    const next = result.trim();
    if (!next || next === group.title) return;
    await updateGroup(group.id, { title: next });
  }

  function folderContextMenuItems(group: PanelGroup): ContextMenuItem[] {
    const allOpen = group.tabs.every((tab) => tab.isOpen);
    const noneOpen = group.tabs.every((tab) => !tab.isOpen);
    const targetSpaces = otherSpaces();
    const items: ContextMenuItem[] = [
      {
        type: 'action',
        label: 'Open All',
        disabled: allOpen,
        onSelect: () => void openAllInGroup(group.id),
      },
      {
        type: 'action',
        label: 'Close All',
        disabled: noneOpen,
        onSelect: () => void closeAllInGroup(group),
      },
      { type: 'separator' },
      {
        type: 'action',
        label: 'Rename folder…',
        onSelect: () => void renameFolder(group),
      },
    ];

    if (targetSpaces.length > 0) {
      items.push(
        moveToSubmenu((spaceId) => void moveFolderToSpace(group.id, spaceId)),
      );
    }

    items.push(
      { type: 'separator' },
      {
        type: 'action',
        label: 'Ungroup',
        onSelect: () => void ungroupFolder(group),
      },
    );
    if (group.pinned) {
      items.push({
        type: 'action',
        label: 'Delete folder and pins…',
        danger: true,
        onSelect: () => void deleteFolderWithPins(group),
      });
    }

    return items;
  }

  // Dissolve the folder, leaving its tabs or pins behind as loose rows.
  async function ungroupFolder(group: PanelGroup) {
    await sendMessage({
      action: 'DELETE_GROUP',
      payload: { groupId: group.id, keepMembers: true },
    });
  }

  async function deleteFolderWithPins(group: PanelGroup) {
    const count = group.tabs.length;
    const confirmed = await confirmDialog({
      title: 'Delete folder',
      message: `Delete "${group.title}" and its ${count} ${count === 1 ? 'pin' : 'pins'}? Open tabs stay open.`,
      confirmLabel: 'Delete',
      danger: true,
    });
    if (!confirmed) return;

    await sendMessage({ action: 'DELETE_GROUP', payload: { groupId: group.id } });
    showUndoToast(`Deleted "${group.title}"`);
  }

  // Deferred "Close all": hide the loose tabs now, start the restore window, and
  // actually close them when it expires. Restoring just un-hides them.
  function confirmCloseAll() {
    const ids = closeAllTabIds;
    if (ids.length === 0) return;

    clearTimeout(pendingCloseTimer);
    pendingCloseTabIds = new Set(ids);

    // If the active tab is one of the ones we're hiding, move focus off it now
    // (to the last-used tab in the space, or the blank page) so it isn't left in
    // front during the restore window. Remember it so Restore can re-focus it.
    const activeId = panelState.activeTabId;
    closeAllRestoreActiveTabId =
      activeId !== null && pendingCloseTabIds.has(activeId) ? activeId : null;
    if (closeAllRestoreActiveTabId !== null) {
      void sendMessage({
        action: 'PRESERVE_CLOSE_FOCUS',
        payload: { tabIds: ids },
      });
    }

    pendingCloseTimer = setTimeout(() => {
      void finalizeCloseAll();
    }, closeAllRestoreMs);
  }

  async function finalizeCloseAll() {
    pendingCloseTimer = undefined;
    closeAllRestoreActiveTabId = null;
    const ids = [...pendingCloseTabIds];

    // Close first, THEN clear the hidden set. Clearing before the close lands
    // would un-hide the tabs for the round-trip and flash them back in.
    if (ids.length > 0) {
      await sendMessage({ action: 'CLOSE_TABS', payload: { tabIds: ids } });
    }
    pendingCloseTabIds = new Set();
  }

  // `reactivatePreviousTab` re-focuses the tab that was active when "Close all"
  // moved focus away. We skip it when the restore was triggered by the user
  // re-activating a hidden tab themselves (they're already where they want).
  function restoreClosedTabs(reactivatePreviousTab = true) {
    clearTimeout(pendingCloseTimer);
    pendingCloseTimer = undefined;
    pendingCloseTabIds = new Set();

    const previousActiveTabId = closeAllRestoreActiveTabId;
    closeAllRestoreActiveTabId = null;
    if (reactivatePreviousTab && previousActiveTabId !== null) {
      void sendMessage({
        action: 'ACTIVATE_TAB',
        payload: { tabId: previousActiveTabId },
      });
    }
  }

  $effect(() => () => clearTimeout(pendingCloseTimer));

  function openSettings() {
    settingsOpen = true;
    settingsStatus = null;
    settingsError = null;
  }

  function persistPreferences() {
    void savePreferences({
      tabTitleFontSize,
      theme,
      density,
      syncEnabled,
      closeAllRestoreSeconds,
      closeAllHoldToConfirm,
      enableVideoPreview,
      showPlayerControls,
      mediaDebugLogging,
    });
  }

  function setTabTitleFontSize(size: number) {
    tabTitleFontSize = clampTabTitleFontSize(size);
    persistPreferences();
  }

  function setTheme(next: ThemePreference) {
    theme = next;
    persistPreferences();
  }

  function setDensity(next: DensityPreference) {
    density = next;
    persistPreferences();
  }

  function setSyncEnabled(next: boolean) {
    syncEnabled = next;
    persistPreferences();
  }

  function setCloseAllRestoreSeconds(seconds: number) {
    closeAllRestoreSeconds = clampCloseAllRestoreSeconds(seconds);
    persistPreferences();
  }

  function setCloseAllHoldToConfirm(next: boolean) {
    closeAllHoldToConfirm = next;
    persistPreferences();
  }

  function setEnableVideoPreview(next: boolean) {
    enableVideoPreview = next;
    if (!next) mirroredTabIds = new Set();
    persistPreferences();
  }

  function setMediaDebugLogging(next: boolean) {
    mediaDebugLogging = next;
    persistPreferences();
  }

  function setShowPlayerControls(next: boolean) {
    showPlayerControls = next;
    persistPreferences();
  }

  function openKeyboardShortcuts() {
    void chrome.tabs.create({ url: 'chrome://extensions/shortcuts' });
  }

  function downloadJsonFile(filename: string, data: string) {
    const url = URL.createObjectURL(
      new Blob([data], { type: 'application/json' }),
    );
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = filename;
    anchor.rel = 'noopener';
    document.body.append(anchor);
    anchor.click();
    anchor.remove();
    URL.revokeObjectURL(url);
  }

  async function exportSpaceData() {
    settingsBusy = true;
    settingsStatus = null;
    settingsError = null;

    try {
      const response = await sendRawMessage<ExportSpaceDataResponse>({
        action: 'EXPORT_SPACE_DATA',
        payload: {},
      });
      downloadJsonFile(response.filename, response.data);
      settingsStatus = 'Exported';
    } catch (error) {
      settingsError =
        error instanceof Error ? error.message : 'Unable to export';
    } finally {
      settingsBusy = false;
    }
  }

  async function importSpaceData(file: File) {
    const confirmed = await confirmDialog({
      title: 'Import Space Data',
      message: 'Replace current fantab spaces with this file?',
      confirmLabel: 'Import',
      danger: true,
    });
    if (!confirmed) return;

    settingsBusy = true;
    settingsStatus = null;
    settingsError = null;

    try {
      const data = await file.text();
      const nextState = await sendRawMessage<PanelState>({
        action: 'IMPORT_SPACE_DATA',
        payload: { data },
      });
      panelState = nextState;
      settingsStatus = 'Imported';
    } catch (error) {
      settingsError =
        error instanceof Error ? error.message : 'Unable to import';
    } finally {
      settingsBusy = false;
    }
  }

  async function resetToDefaults() {
    const confirmed = await confirmDialog({
      title: 'Reset to defaults',
      message:
        'This clears all spaces, home pins, and saved settings, returning fantab to a fresh state. Open tabs stay open. This cannot be undone.',
      confirmLabel: 'Reset',
      danger: true,
    });
    if (!confirmed) return;

    settingsBusy = true;
    settingsStatus = null;
    settingsError = null;

    try {
      const nextState = await sendRawMessage<PanelState>({
        action: 'RESET_SPACE_DATA',
        payload: {},
      });
      panelState = nextState;

      tabTitleFontSize = DEFAULT_PREFERENCES.tabTitleFontSize;
      theme = DEFAULT_PREFERENCES.theme;
      density = DEFAULT_PREFERENCES.density;
      syncEnabled = DEFAULT_PREFERENCES.syncEnabled;
      closeAllRestoreSeconds = DEFAULT_PREFERENCES.closeAllRestoreSeconds;
      closeAllHoldToConfirm = DEFAULT_PREFERENCES.closeAllHoldToConfirm;
      enableVideoPreview = DEFAULT_PREFERENCES.enableVideoPreview;
      mirroredTabIds = new Set();
      showPlayerControls = DEFAULT_PREFERENCES.showPlayerControls;
      mediaDebugLogging = DEFAULT_PREFERENCES.mediaDebugLogging;
      await savePreferences(DEFAULT_PREFERENCES);

      settingsStatus = 'Reset to defaults';
    } catch (error) {
      settingsError =
        error instanceof Error ? error.message : 'Unable to reset';
    } finally {
      settingsBusy = false;
    }
  }

  function tabCount(n: number): string {
    return `${n} ${n === 1 ? 'tab' : 'tabs'}`;
  }

  const selectedTabsList = $derived(
    visibleTabs.filter((tab) => selectedKeys.has(tab.key)),
  );

  // Refs for every selected row, handed to the rows so a drag that starts on a
  // selected row carries the whole selection (multi-select drag in/out of
  // folders). A single, unselected row drags on its own.
  const selectionMembers = $derived(
    selectedTabsList.map(
      (tab): DragMember => ({
        ref: tab.isHomePin
          ? { kind: 'pin', homePinId: tab.homePinId as string }
          : { kind: 'tab', tabId: tab.tabId as number },
        sourceGroupId: tab.groupId,
        url: tab.url,
        title: tab.alias ?? undefined,
      }),
    ),
  );

  function selectedTabs(): PanelTab[] {
    return selectedTabsList;
  }

  async function pinSelectedTabs(tabs: PanelTab[]) {
    const tabIds = tabs
      .filter((tab) => !tab.isHomePin && tab.tabId !== null)
      .map((tab) => tab.tabId!);
    if (tabIds.length === 0) return;
    clearSelection();
    await sendMessage({ action: 'CREATE_HOME_PINS', payload: { tabIds } });
  }

  async function unpinSelectedTabs(tabs: PanelTab[]) {
    const homePinIds = tabs
      .filter((tab) => tab.isHomePin && tab.homePinId)
      .map((tab) => tab.homePinId!);
    if (homePinIds.length === 0) return;
    clearSelection();
    await sendMessage({ action: 'REMOVE_HOME_PINS', payload: { homePinIds } });
    showUndoToast(
      homePinIds.length === 1
        ? 'Pin removed'
        : `${homePinIds.length} pins removed`,
    );
  }

  async function removePin(tab: PanelTab) {
    if (!tab.homePinId) return;
    await sendMessage({
      action: 'REMOVE_HOME_PIN',
      payload: { homePinId: tab.homePinId },
    });
    showUndoToast(`Removed pin "${tab.displayName}"`);
  }

  function liveTabIds(tabs: PanelTab[]): number[] {
    return tabs
      .filter((tab) => tab.isOpen && tab.tabId !== null)
      .map((tab) => tab.tabId!);
  }

  async function reloadTabs(tabs: PanelTab[]) {
    const tabIds = liveTabIds(tabs);
    if (tabIds.length === 0) return;
    await sendMessage({ action: 'RELOAD_TABS', payload: { tabIds } });
  }

  async function duplicateTabs(tabs: PanelTab[]) {
    const tabIds = liveTabIds(tabs);
    if (tabIds.length === 0) return;
    await sendMessage({ action: 'DUPLICATE_TABS', payload: { tabIds } });
  }

  // Chrome won't unload the tab in front, and an unloaded tab can't be again.
  function sleepableTabs(tabs: PanelTab[]): PanelTab[] {
    return tabs.filter(
      (tab) =>
        tab.isOpen && tab.tabId !== null && !tab.isActive && !tab.isDiscarded,
    );
  }

  async function sleepTabs(tabs: PanelTab[]) {
    const tabIds = liveTabIds(sleepableTabs(tabs));
    if (tabIds.length === 0) return;
    await sendMessage({ action: 'DISCARD_TABS', payload: { tabIds } });
  }

  // Plain tabs only: a home pin is available in every window already.
  function windowMovableTabIds(tabs: PanelTab[]): number[] {
    return liveTabIds(tabs.filter((tab) => !tab.isHomePin));
  }

  async function moveTabsToWindow(tabIds: number[], target: number | 'new') {
    if (tabIds.length === 0) return;
    clearSelection();
    await sendMessage({
      action: 'MOVE_TABS_TO_WINDOW',
      payload: { tabIds, target },
    });
  }

  // Every open unpinned tab of this space in this window, in list order,
  // regardless of the search filter or collapsed folders — what "Close other
  // tabs" and "Close tabs below" count from.
  function unpinnedTabsInOrder(): PanelTab[] {
    return mergeSection(
      panelState.ungroupedTabs.filter(
        (tab) => !(tab.tabId !== null && pendingCloseTabIds.has(tab.tabId)),
      ),
      panelState.unpinnedGroups,
    ).flatMap((entry) =>
      entry.kind === 'row' ? [entry.tab] : entry.group.tabs,
    );
  }

  // A row dragged from the list (or a selection, or a folder) dropped on a
  // space in the dock moves there.
  async function dropOnSpace(spaceId: string, drag: DragState) {
    if (drag.ref.kind === 'folder') {
      await moveFolderToSpace(drag.ref.groupId, spaceId);
      return;
    }

    const refs = drag.members?.map((member) => member.ref) ?? [drag.ref];
    const tabIds: number[] = [];
    const homePinIds: string[] = [];
    for (const ref of refs) {
      if (ref.kind === 'tab') tabIds.push(ref.tabId);
      else if (ref.kind === 'pin') homePinIds.push(ref.homePinId);
    }
    if (tabIds.length === 0 && homePinIds.length === 0) return;

    clearSelection();
    await sendMessage({
      action: 'MOVE_TABS_TO_SPACE',
      payload: { spaceId, tabIds, homePinIds },
    });
  }

  async function reorderSpace(
    spaceId: string,
    targetSpaceId: string,
    position: 'before' | 'after',
  ) {
    await sendMessage({
      action: 'REORDER_SPACES',
      payload: { spaceId, targetSpaceId, position },
    });
  }

  async function closeSelectedTabs(tabs: PanelTab[]) {
    const tabIds = tabs
      .filter((tab) => tab.isOpen && tab.tabId !== null)
      .map((tab) => tab.tabId!);
    if (tabIds.length === 0) return;
    clearSelection();
    await sendMessage({ action: 'CLOSE_TABS', payload: { tabIds } });
  }

  async function moveSelectedTabsToSpace(tabs: PanelTab[], spaceId: string) {
    const tabIds = tabs
      .filter((tab) => !tab.isHomePin && tab.tabId !== null)
      .map((tab) => tab.tabId!);
    const homePinIds = tabs
      .filter((tab) => tab.isHomePin && tab.homePinId)
      .map((tab) => tab.homePinId!);
    if (tabIds.length === 0 && homePinIds.length === 0) return;
    clearSelection();
    await sendMessage({
      action: 'MOVE_TABS_TO_SPACE',
      payload: { spaceId, tabIds, homePinIds },
    });
  }

  async function moveMembersToGroup(
    groupId: string,
    tabIds: number[],
    homePinIds: string[],
  ) {
    if (tabIds.length === 0 && homePinIds.length === 0) return;
    clearSelection();
    await sendMessage({
      action: 'MOVE_MEMBERS_TO_GROUP',
      payload: { groupId, tabIds, homePinIds },
    });
  }

  // Bring in what was dropped from outside this list: a tab dragged over from
  // another window's fantab moves here itself; a link dropped from a page (or a
  // pin, or a tab from another profile) opens as a new tab in the active space.
  async function openExternalDrop(
    items: { url: string; alias?: string; tabId?: number }[],
  ) {
    if (items.length === 0) return;
    await sendMessage({ action: 'OPEN_URLS', payload: { items } });
  }

  async function removeMembersFromGroup(members: {
    tabIds: number[];
    homePinIds: string[];
  }) {
    if (members.tabIds.length === 0 && members.homePinIds.length === 0) return;
    clearSelection();
    await sendMessage({
      action: 'REMOVE_MEMBERS_FROM_GROUP',
      payload: members,
    });
  }

  // Every space other than the one currently shown — the candidates a row,
  // selection, or folder can be moved into.
  function otherSpaces() {
    return panelState.spaces.filter(
      (space) => space.id !== panelState.activeSpaceId,
    );
  }

  interface FolderMoveTarget {
    id: string;
    title: string;
    tabIds: number[];
    homePinIds: string[];
  }

  // Folders in the active space the given rows can move into, each carrying the
  // subset it can accept. A pinned folder takes anything (live tabs get pinned);
  // an unpinned folder takes live tabs and open home pins (closed pins can't
  // join a live folder). Rows already in a folder skip it.
  function folderMoveTargets(items: PanelTab[]): FolderMoveTarget[] {
    const targets: FolderMoveTarget[] = [];
    for (const group of [
      ...panelState.pinnedGroups,
      ...panelState.unpinnedGroups,
    ]) {
      const tabIds: number[] = [];
      const homePinIds: string[] = [];
      for (const item of items) {
        if (item.groupId === group.id) continue;
        if (item.isHomePin && item.homePinId) {
          if (group.pinned || item.isOpen) homePinIds.push(item.homePinId);
        } else if (!item.isHomePin && item.tabId !== null) {
          tabIds.push(item.tabId);
        }
      }
      if (tabIds.length + homePinIds.length > 0) {
        targets.push({ id: group.id, title: group.title, tabIds, homePinIds });
      }
    }
    return targets;
  }

  // Shared "Move to ›" submenu: the other spaces, then (after a divider) the
  // folders in the current space. `onSelectSpace` receives the chosen space id;
  // folder entries move their carried subset into the folder.
  function moveToSubmenu(
    onSelectSpace: (spaceId: string) => void,
    folders: FolderMoveTarget[] = [],
    windowTabIds: number[] = [],
  ): ContextMenuItem {
    const items: ContextMenuItem[] = otherSpaces().map((space) => ({
      type: 'action',
      label: space.name,
      icon: space.icon,
      onSelect: () => onSelectSpace(space.id),
    }));

    if (folders.length > 0) {
      if (items.length > 0) items.push({ type: 'separator' });
      for (const folder of folders) {
        items.push({
          type: 'action',
          label: folder.title,
          glyph: 'folder',
          onSelect: () =>
            void moveMembersToGroup(folder.id, folder.tabIds, folder.homePinIds),
        });
      }
    }

    // Then windows: each other window of this profile, and a new one.
    if (windowTabIds.length > 0) {
      if (items.length > 0) items.push({ type: 'separator' });
      for (const target of windowTargets) {
        items.push({
          type: 'action',
          label: target.label,
          glyph: 'window',
          hint: tabCount(target.tabCount),
          onSelect: () => void moveTabsToWindow(windowTabIds, target.id),
        });
      }
      items.push({
        type: 'action',
        label: 'New window',
        glyph: 'open-in-new',
        onSelect: () => void moveTabsToWindow(windowTabIds, 'new'),
      });
    }

    return { type: 'submenu', label: 'Move to', items };
  }

  function bulkContextMenuItems(): ContextMenuItem[] {
    const tabs = selectedTabs();
    const pinnable = tabs.filter((tab) => !tab.isHomePin && tab.tabId !== null);
    const pinned = tabs.filter((tab) => tab.isHomePin && tab.homePinId);
    const groupableTabs = tabs.filter(
      (tab) => !tab.isHomePin && tab.tabId !== null,
    );
    const groupablePins = tabs.filter((tab) => tab.isHomePin && tab.homePinId);
    const groupableCount = groupableTabs.length + groupablePins.length;
    const movableCount = groupableCount;
    const closable = tabs.filter((tab) => tab.isOpen && tab.tabId !== null);
    const targetSpaces = otherSpaces();
    const folderTargets = folderMoveTargets(tabs);
    const items: ContextMenuItem[] = [];

    if (pinnable.length > 0) {
      items.push({
        type: 'action',
        label: `Pin ${tabCount(pinnable.length)}`,
        onSelect: () => void pinSelectedTabs(tabs),
      });
    }

    if (pinned.length > 0) {
      items.push({
        type: 'action',
        label: `Unpin ${tabCount(pinned.length)}`,
        onSelect: () => void unpinSelectedTabs(tabs),
      });
    }

    if (groupableCount > 0) {
      items.push({
        type: 'action',
        label: `New folder from ${tabCount(groupableCount)}`,
        onSelect: () =>
          void createGroup(
            groupableTabs.map((tab) => tab.tabId!),
            groupablePins.map((tab) => tab.homePinId!),
          ),
      });
    }

    const windowTabIds = windowMovableTabIds(tabs);
    if (
      (movableCount > 0 && targetSpaces.length > 0) ||
      folderTargets.length > 0 ||
      windowTabIds.length > 0
    ) {
      items.push(
        moveToSubmenu(
          (spaceId) => void moveSelectedTabsToSpace(tabs, spaceId),
          folderTargets,
          windowTabIds,
        ),
      );
    }

    if (closable.length > 0) {
      const sleepable = sleepableTabs(tabs);
      items.push(
        { type: 'separator' },
        {
          type: 'action',
          label: `Reload ${tabCount(closable.length)}`,
          onSelect: () => void reloadTabs(tabs),
        },
        {
          type: 'action',
          label: `Sleep ${tabCount(sleepable.length)}`,
          disabled: sleepable.length === 0,
          onSelect: () => void sleepTabs(tabs),
        },
      );
    }

    if (closable.length > 0) {
      if (items.length > 0) items.push({ type: 'separator' });
      items.push({
        type: 'action',
        label: `Close ${tabCount(closable.length)}`,
        danger: true,
        onSelect: () => void closeSelectedTabs(tabs),
      });
    }

    return items;
  }

  function contextMenuItems(tab: PanelTab): ContextMenuItem[] {
    if (selectedKeys.size > 1 && selectedKeys.has(tab.key)) {
      return bulkContextMenuItems();
    }

    const items: ContextMenuItem[] = [];
    const copyTarget = tab.homeUrl ?? tab.url;
    const targetSpaces = otherSpaces();

    if (copyTarget) {
      items.push({
        type: 'action',
        label: 'Copy URL',
        onSelect: () => void copyToClipboard(copyTarget),
      });
    }

    const isLive = tab.isOpen && tab.tabId !== null;

    if (isLive && !tab.isHomePin) {
      items.push({
        type: 'action',
        label: 'Reload',
        onSelect: () => void reloadTabs([tab]),
      });
    }

    if (tab.isHomePin && tab.homePinId) {
      if (tab.isOpen) {
        items.push({
          type: 'action',
          label: tab.atHome ? 'Reload' : 'Return to home URL',
          onSelect: () =>
            void sendMessage({
              action: 'GO_HOME',
              payload: { homePinId: tab.homePinId! },
            }),
        });
      }
      items.push({
        type: 'action',
        label: 'Edit URL…',
        onSelect: () => void editHomePinUrl(tab),
      });
    }

    if (isLive) {
      items.push({
        type: 'action',
        label: 'Duplicate',
        onSelect: () => void duplicateTabs([tab]),
      });
    }

    items.push({
      type: 'action',
      label: 'Rename…',
      onSelect: () => void renameViaDialog(tab),
    });

    const folderTargets = folderMoveTargets([tab]);
    const windowTabIds = windowMovableTabIds([tab]);
    if (
      (targetSpaces.length > 0 ||
        folderTargets.length > 0 ||
        windowTabIds.length > 0) &&
      (tab.homePinId || tab.tabId !== null)
    ) {
      items.push({ type: 'separator' });

      items.push(
        moveToSubmenu(
          (spaceId) =>
            void sendMessage({
              action: 'MOVE_TAB_TO_SPACE',
              payload: {
                spaceId,
                tabId: tab.tabId ?? undefined,
                homePinId: tab.homePinId ?? undefined,
              },
            }),
          folderTargets,
          windowTabIds,
        ),
      );
    }

    if (!tab.isHomePin && tab.tabId !== null) {
      items.push({
        type: 'action',
        label: 'Pin as home',
        onSelect: () =>
          void sendMessage({
            action: 'CREATE_HOME_PIN',
            payload: { tabId: tab.tabId! },
          }),
      });
    }

    if (tab.homePinId || tab.tabId !== null) {
      items.push({
        type: 'action',
        label: 'New folder',
        onSelect: () =>
          void createGroup(
            tab.isHomePin || tab.tabId === null ? [] : [tab.tabId],
            tab.isHomePin && tab.homePinId ? [tab.homePinId] : [],
          ),
      });
    }

    if (tab.groupId) {
      items.push({
        type: 'action',
        label: 'Remove from folder',
        onSelect: () => void removeFromGroup(memberRefFor(tab)),
      });
    }

    if (tab.isOpen && tab.tabId !== null) {
      items.push({
        type: 'action',
        label: tab.isMuted ? 'Unmute tab' : 'Mute tab',
        onSelect: () =>
          void sendMessage({
            action: 'SET_TAB_MUTED',
            payload: { tabId: tab.tabId!, muted: !tab.isMuted },
          }),
      });
      items.push({
        type: 'action',
        label: tab.isDiscarded ? 'Asleep' : 'Sleep tab',
        disabled: sleepableTabs([tab]).length === 0,
        onSelect: () => void sleepTabs([tab]),
      });
    }

    items.push({ type: 'separator' });

    if (isLive && !tab.isHomePin) {
      const ordered = unpinnedTabsInOrder();
      const position = ordered.findIndex((other) => other.key === tab.key);
      const others = liveTabIds(ordered.filter((other) => other.key !== tab.key));
      const below = position === -1 ? [] : liveTabIds(ordered.slice(position + 1));

      items.push(
        {
          type: 'action',
          label:
            others.length > 0
              ? `Close ${others.length} other ${others.length === 1 ? 'tab' : 'tabs'}`
              : 'Close other tabs',
          danger: true,
          disabled: others.length === 0,
          onSelect: () =>
            void sendMessage({ action: 'CLOSE_TABS', payload: { tabIds: others } }),
        },
        {
          type: 'action',
          label:
            below.length > 0
              ? `Close ${tabCount(below.length)} below`
              : 'Close tabs below',
          danger: true,
          disabled: below.length === 0,
          onSelect: () =>
            void sendMessage({ action: 'CLOSE_TABS', payload: { tabIds: below } }),
        },
      );
    }

    if (tab.isHomePin && tab.homePinId) {
      items.push({
        type: 'action',
        label: 'Remove pin',
        danger: true,
        onSelect: () => void removePin(tab),
      });
    }

    if (tab.isOpen && tab.tabId !== null) {
      items.push({
        type: 'action',
        label: 'Close tab',
        danger: true,
        onSelect: () =>
          void sendMessage({
            action: 'CLOSE_TAB',
            payload: { tabId: tab.tabId! },
          }),
      });
    }

    return items;
  }

  interface GroupMemberRef {
    tabId?: number;
    homePinId?: string;
  }

  // A home pin is only ever in a pinned group (keyed by pin id); a live tab is
  // only ever in an unpinned group (keyed by tab id).
  function memberRefFor(tab: PanelTab): GroupMemberRef {
    return tab.isHomePin
      ? { homePinId: tab.homePinId ?? undefined }
      : { tabId: tab.tabId ?? undefined };
  }

  async function updateGroup(
    groupId: string,
    updates: { title?: string; collapsed?: boolean; peek?: boolean },
  ) {
    await sendMessage({
      action: 'UPDATE_GROUP',
      payload: { groupId, ...updates },
    });
  }

  async function closeGroup(groupId: string) {
    await sendMessage({
      action: 'CLOSE_GROUP',
      payload: { groupId },
    });
  }

  async function moveFolderToSpace(groupId: string, spaceId: string) {
    clearSelection();
    await sendMessage({
      action: 'MOVE_GROUP_TO_SPACE',
      payload: { groupId, spaceId },
    });
  }

  async function pinGroup(groupId: string) {
    await sendMessage({
      action: 'PIN_GROUP',
      payload: { groupId },
    });
  }

  async function unpinGroup(groupId: string) {
    await sendMessage({
      action: 'UNPIN_GROUP',
      payload: { groupId },
    });
  }

  async function openAllInGroup(groupId: string) {
    await sendMessage({
      action: 'OPEN_ALL_IN_GROUP',
      payload: { groupId },
    });
  }

  // Close every open tab in a folder. Closing an unpinned folder's tabs
  // dissolves the folder, so confirm first; a pinned folder keeps its pins.
  async function closeAllInGroup(group: PanelGroup) {
    const openCount = group.tabs.filter((tab) => tab.isOpen).length;
    if (openCount === 0) return;

    if (!group.pinned) {
      const confirmed = await confirmDialog({
        title: 'Close all',
        message: `Close all ${openCount} tab${openCount === 1 ? '' : 's'} in "${group.title}"?`,
        confirmLabel: 'Close',
        danger: true,
      });
      if (!confirmed) return;
    }

    await closeGroup(group.id);
  }

  async function removeFromGroup(member: GroupMemberRef) {
    await sendMessage({
      action: 'REMOVE_FROM_GROUP',
      payload: { ...member },
    });
  }

  async function reorderSection(
    dragged: SectionUnitRef,
    target: SectionUnitRef,
    position: 'before' | 'after',
  ) {
    await sendMessage({
      action: 'REORDER_SECTION',
      payload: { dragged, target, position },
    });
  }

  async function switchSpace(spaceId: string) {
    clearSelection();
    await sendMessage({
      action: 'SWITCH_SPACE',
      payload: { spaceId },
    });
  }

  async function createSpace(name: string, icon: SpaceIcon) {
    clearSelection();
    await sendMessage({
      action: 'CREATE_SPACE',
      payload: { name, icon },
    });
  }

  async function updateSpace(
    spaceId: string,
    updates: { name?: string; icon?: SpaceIcon },
  ) {
    await sendMessage({
      action: 'UPDATE_SPACE',
      payload: { spaceId, ...updates },
    });
  }

  async function deleteSpace(spaceId: string) {
    const name = panelState.spaces.find((space) => space.id === spaceId)?.name;
    clearSelection();
    await sendMessage({
      action: 'DELETE_SPACE',
      payload: { spaceId },
    });
    showUndoToast(name ? `Deleted "${name}"` : 'Space deleted');
  }

  function spaceShortcutIndex(event: KeyboardEvent): number | null {
    if (
      event.defaultPrevented ||
      event.isComposing ||
      !event.ctrlKey ||
      event.metaKey ||
      event.altKey ||
      event.shiftKey
    ) {
      return null;
    }

    const codeMatch = /^(?:Digit|Numpad)([1-9])$/.exec(event.code);
    const digit =
      codeMatch?.[1] ?? (/^[1-9]$/.test(event.key) ? event.key : null);
    return digit ? Number(digit) - 1 : null;
  }

  async function switchSpaceByIndex(index: number) {
    clearSelection();
    await sendMessage({
      action: 'SWITCH_SPACE_BY_INDEX',
      payload: { index },
    });
  }

  function scrollNavKeyIntoView(key: string) {
    void tick().then(() => {
      document
        .querySelector(`[data-nav-key="${CSS.escape(key)}"]`)
        ?.scrollIntoView({ block: 'nearest' });
    });
  }

  // Move the highlight one row up or down. With `extend`, the anchor stays put
  // and the range between it and the moving end is selected (this list's rows
  // only: search hits from elsewhere can't be acted on in bulk).
  function moveSelection(delta: 1 | -1, extend = false) {
    if (navKeys.length === 0) return;

    if (extend && selectionAnchor) {
      const keys = visibleTabs.map((tab) => tab.key);
      const from = keys.indexOf(rangeCursor ?? selectionAnchor);
      if (from === -1) return;
      const cursor = keys[Math.min(Math.max(from + delta, 0), keys.length - 1)];
      selectRange(selectionAnchor, cursor);
      rangeCursor = cursor;
      scrollNavKeyIntoView(cursor);
      return;
    }

    const current = navKeys.indexOf(selectionAnchor ?? '');
    const next =
      current === -1
        ? delta === 1
          ? 0
          : navKeys.length - 1
        : Math.min(Math.max(current + delta, 0), navKeys.length - 1);
    selectSingle(navKeys[next]);
    scrollNavKeyIntoView(navKeys[next]);
  }

  async function activateSelection() {
    const selectedTab = findTabByKey(selectionAnchor);
    if (selectedTab) {
      await activateTab(selectedTab);
      return;
    }

    const entry = elsewhereResults.find(
      (candidate) => candidate.key === selectionAnchor,
    );
    if (entry) await activateElsewhere(entry);
  }

  // Arrow keys and Enter typed in the search field drive the results.
  function handleSearchKey(key: 'ArrowDown' | 'ArrowUp' | 'Enter') {
    if (key === 'Enter') void activateSelection();
    else moveSelection(key === 'ArrowDown' ? 1 : -1);
  }

  async function handleKeydown(event: KeyboardEvent) {
    const spaceIndex = spaceShortcutIndex(event);
    if (spaceIndex !== null) {
      event.preventDefault();
      await switchSpaceByIndex(spaceIndex);
      return;
    }

    const target = event.target as HTMLElement | null;
    const isTextInput =
      target instanceof HTMLInputElement ||
      target instanceof HTMLTextAreaElement ||
      target instanceof HTMLSelectElement;
    // Cmd on macOS, Ctrl elsewhere; either is accepted on both.
    const mod = (event.metaKey || event.ctrlKey) && !event.altKey;
    const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;

    // A dialog, the settings sheet or a menu owns the keyboard while it's up.
    const overlayOpen =
      settingsOpen || contextMenu !== null || get(dialogRequest) !== null;

    if (mod && !event.shiftKey && key === 'f' && !overlayOpen) {
      event.preventDefault();
      focusSearch();
      return;
    }

    if (isTextInput && event.key !== 'Escape') return;

    if (event.key === 'Escape') {
      if (selectedKeys.size > 1 && selectionAnchor) {
        selectSingle(selectionAnchor);
        event.preventDefault();
      } else if (searchQuery) {
        searchQuery = '';
        event.preventDefault();
      }
      return;
    }

    if (overlayOpen || event.isComposing) return;

    if (mod && !event.shiftKey) {
      if (key === 'a') {
        if (visibleTabs.length === 0) return;
        event.preventDefault();
        selectedKeys = new Set(visibleTabs.map((tab) => tab.key));
        selectionAnchor ??= visibleTabs[0].key;
        rangeCursor = null;
      } else if (key === 'z') {
        // Undo the last destructive edit while it's on offer; otherwise bring
        // back the tab most recently closed in this space.
        event.preventDefault();
        if (undoToast) await undoLastEdit();
        else if (panelState.recentlyClosed.length > 0) await reopenClosedTab();
      }
      return;
    }

    if (event.metaKey || event.ctrlKey || event.altKey) return;

    if (key === '/') {
      event.preventDefault();
      focusSearch();
      return;
    }

    if (event.key === 'Delete' || event.key === 'Backspace') {
      if (liveTabIds(selectedTabsList).length === 0) return;
      event.preventDefault();
      await closeSelectedTabs(selectedTabsList);
      return;
    }

    if (event.key === 'F2') {
      if (selectedTabsList.length !== 1) return;
      event.preventDefault();
      await renameViaDialog(selectedTabsList[0]);
      return;
    }

    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      if (navKeys.length === 0) return;
      event.preventDefault();
      moveSelection(event.key === 'ArrowDown' ? 1 : -1, event.shiftKey);
      return;
    }

    if (event.key === 'Enter' && navKeys.length > 0) {
      event.preventDefault();
      await activateSelection();
    }
  }

  function flashCopied(tabId: number) {
    const tab = visibleTabs.find((candidate) => candidate.tabId === tabId);
    if (!tab) return;

    copiedKey = tab.key;
    clearTimeout(copiedTimer);
    copiedTimer = setTimeout(() => {
      copiedKey = null;
    }, 1500);
  }

  $effect(() => {
    document.documentElement.style.setProperty(
      '--tab-title-font-size',
      `${tabTitleFontSize}px`,
    );
  });

  $effect(() => {
    const root = document.documentElement;
    if (theme === 'system') delete root.dataset.theme;
    else root.dataset.theme = theme;
  });

  $effect(() => {
    document.documentElement.dataset.density = density;
  });

  $effect(() => {
    void refreshPanelState();
    void loadPreferences().then((prefs) => {
      tabTitleFontSize = prefs.tabTitleFontSize;
      theme = prefs.theme;
      density = prefs.density;
      syncEnabled = prefs.syncEnabled;
      closeAllRestoreSeconds = prefs.closeAllRestoreSeconds;
      closeAllHoldToConfirm = prefs.closeAllHoldToConfirm;
      enableVideoPreview = prefs.enableVideoPreview;
      showPlayerControls = prefs.showPlayerControls;
      mediaDebugLogging = prefs.mediaDebugLogging;
    });

    const onMessage = (message: BroadcastMessage) => {
      if (message.action === 'PANEL_STATE_UPDATED') {
        void refreshPanelState();
        if (isSearching) void refreshSearchIndex();
      } else if (message.action === 'URL_COPIED') {
        flashCopied(message.payload.tabId);
      } else if (message.action === 'FOCUS_SEARCH') {
        void resolvePanelWindowId().then((windowId) => {
          if (message.payload.windowId !== windowId) return;
          window.focus();
          focusSearch();
        });
      }
    };

    chrome.runtime.onMessage.addListener(onMessage);

    // The search shortcut may have just opened this panel, in which case its
    // broadcast went out before we were listening; the background leaves a
    // short-lived note for exactly that.
    void (async () => {
      try {
        const windowId = await resolvePanelWindowId();
        const stored = await chrome.storage.session.get(PENDING_SEARCH_FOCUS_KEY);
        const pending = stored[PENDING_SEARCH_FOCUS_KEY] as
          | { windowId: number; at: number }
          | undefined;
        if (!pending || pending.windowId !== windowId) return;

        await chrome.storage.session.remove(PENDING_SEARCH_FOCUS_KEY);
        if (Date.now() - pending.at < 5000) focusSearch();
      } catch {
        // Session storage unavailable: the shortcut just opens the panel.
      }
    })();

    return () => {
      chrome.runtime.onMessage.removeListener(onMessage);
    };
  });
</script>

<svelte:window onkeydown={handleKeydown} />

<div class="app">
  <Header
    {searchQuery}
    bind:searchOpen
    focusSignal={searchFocusSignal}
    hasRecentlyClosed={panelState.recentlyClosed.length > 0}
    onSearchChange={(query) => (searchQuery = query)}
    onSearchKey={handleSearchKey}
    onOpenSettings={openSettings}
    onOpenRecentlyClosed={openRecentlyClosedMenu}
    onCollapse={collapseSidebar}
  />

  {#if errorMessage}
    <div class="error">{errorMessage}</div>
  {/if}

  <TabList
    {pinnedEntries}
    {unpinnedEntries}
    spaceName={activeSpace?.name ?? ''}
    spaceIcon={activeSpace?.icon ?? 'circle'}
    searching={isSearching}
    {selectedKeys}
    {selectionMembers}
    {copiedKey}
    onActivate={activateTab}
    onCreateTab={() => sendMessage({ action: 'CREATE_TAB', payload: {} })}
    onSelect={selectRow}
    onClose={(tabId) =>
      sendMessage({ action: 'CLOSE_TAB', payload: { tabId } })}
    onToggleMute={(tabId, muted) =>
      sendMessage({ action: 'SET_TAB_MUTED', payload: { tabId, muted } })}
    onTogglePiP={togglePictureInPicture}
    onTogglePlayback={toggleTabPlayback}
    onRename={renameTab}
    onCreateHomePin={(tabId) =>
      sendMessage({ action: 'CREATE_HOME_PIN', payload: { tabId } })}
    onGoHome={(homePinId) =>
      sendMessage({ action: 'GO_HOME', payload: { homePinId } })}
    onContextMenu={openContextMenu}
    onGroupContextMenu={openGroupContextMenu}
    onUpdateGroup={updateGroup}
    onDropMembers={(groupId, members) =>
      moveMembersToGroup(groupId, members.tabIds, members.homePinIds)}
    onRemoveMembers={removeMembersFromGroup}
    onDropExternal={openExternalDrop}
    elsewhere={elsewhereResults}
    onActivateElsewhere={activateElsewhere}
    onCloseGroup={closeGroup}
    onPinGroup={pinGroup}
    onUnpinGroup={unpinGroup}
    onOpenAllInGroup={openAllInGroup}
    onReorder={reorderSection}
    closeAllCount={closeAllTabIds.length}
    closeAllPending={pendingCloseTabIds.size > 0}
    closeAllPendingCount={pendingCloseTabIds.size}
    {closeAllRestoreMs}
    {closeAllHoldToConfirm}
    onCloseAll={confirmCloseAll}
    onRestoreClosed={() => restoreClosedTabs()}
  />

  {#if panelState.activeMedia && showPlayerControls}
    <PlayerBar
      media={panelState.activeMedia}
      sources={panelState.mediaSources}
      pinned={panelState.mediaSourcePinned}
      mirrorOn={mirroredTabIds.has(panelState.activeMedia.tabId)}
      onSelectSource={selectMediaSource}
      onToggleMirror={toggleMediaMirror}
      onPlayPause={toggleMediaPlayback}
      onNext={mediaNext}
      onPrev={mediaPrev}
      onSetVolume={setMediaVolume}
      onActivate={() =>
        panelState.activeMedia &&
        sendMessage({
          action: 'ACTIVATE_TAB',
          payload: { tabId: panelState.activeMedia.tabId },
        })}
      onTogglePiP={() =>
        panelState.activeMedia &&
        togglePictureInPicture(panelState.activeMedia.tabId)}
      {enableVideoPreview}
    />
  {/if}

  {#if undoToast}
    <UndoToast
      message={undoToast.message}
      onUndo={undoLastEdit}
      onDismiss={dismissUndoToast}
    />
  {/if}

  <SpaceDock
    spaces={panelState.spaces}
    activeSpaceId={panelState.activeSpaceId}
    onSwitchSpace={switchSpace}
    onCreateSpace={createSpace}
    onUpdateSpace={updateSpace}
    onDeleteSpace={deleteSpace}
    onReorderSpace={reorderSpace}
    onDropOnSpace={dropOnSpace}
  />

  <DownloadsFan
    onRevealTab={revealTabInActiveSpace}
    onCloseTab={async (tabId) => {
      await sendMessage({ action: 'CLOSE_TAB', payload: { tabId } });
    }}
  />

  {#if contextMenu}
    <ContextMenu
      x={contextMenu.x}
      y={contextMenu.y}
      items={contextMenu.kind === 'folder'
        ? folderContextMenuItems(contextMenu.group)
        : contextMenu.kind === 'recent'
          ? recentlyClosedMenuItems()
          : contextMenuItems(contextMenu.tab)}
      onClose={closeContextMenu}
    />
  {/if}

  {#if settingsOpen}
    <SettingsDialog
      busy={settingsBusy}
      statusMessage={settingsStatus}
      errorMessage={settingsError}
      {tabTitleFontSize}
      {theme}
      {density}
      {syncEnabled}
      {closeAllRestoreSeconds}
      {closeAllHoldToConfirm}
      {enableVideoPreview}
      {showPlayerControls}
      {mediaDebugLogging}
      onClose={() => (settingsOpen = false)}
      onExport={exportSpaceData}
      onImport={importSpaceData}
      onReset={resetToDefaults}
      onTabTitleFontSizeChange={setTabTitleFontSize}
      onThemeChange={setTheme}
      onDensityChange={setDensity}
      onSyncEnabledChange={setSyncEnabled}
      onCloseAllRestoreSecondsChange={setCloseAllRestoreSeconds}
      onCloseAllHoldToConfirmChange={setCloseAllHoldToConfirm}
      onEnableVideoPreviewChange={setEnableVideoPreview}
      onShowPlayerControlsChange={setShowPlayerControls}
      onMediaDebugLoggingChange={setMediaDebugLogging}
      onEditShortcuts={openKeyboardShortcuts}
    />
  {/if}

  <DialogHost />

  {#if selectedTabsList.length > 1}
    <DragPreview tabs={selectedTabsList} />
  {/if}
</div>

<style>
  .app {
    position: relative;
    display: flex;
    flex-direction: column;
    height: 100vh;
    outline: none;
  }

  .error {
    margin: 8px 12px 0;
    padding: 8px;
    border-radius: var(--radius-sm);
    background: var(--danger-bg);
    color: var(--danger-text);
    font-size: 12px;
  }
</style>
