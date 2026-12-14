import type { ActiveMedia, MediaPlayback, TabMediaState } from './types';

export interface MediaTabRecord {
  windowId: number | null;
  state: TabMediaState;
  /**
   * Monotonic marker bumped each time the tab transitions into playing; a higher
   * value means the tab started playing more recently.
   */
  seq: number;
}

/** Plain-object snapshot of the registry, for persisting across worker restarts. */
export interface SerializedMediaRegistry {
  records: Array<[number, MediaTabRecord]>;
  seq: number;
  /** Remembered player-bar target per window key; see {@link selectionKey}. */
  selections?: Array<[string, number]>;
  /** The source the user picked per window key; see {@link selectionKey}. */
  pins?: Array<[string, number]>;
}

export interface PickActiveMediaOptions {
  /** The tab the user picked in the source picker, if any. */
  pinnedTabId?: number | null;
  /** The tab the player bar is already following, if any. */
  currentTabId?: number | null;
  /** The window's foreground tab, used as the explicit hand-off signal. */
  activeTabId?: number | null;
}

/** Session-storage-friendly key for a window id (which may be null). */
export function selectionKey(windowId: number | null): string {
  return String(windowId);
}

function candidateRecord(
  records: ReadonlyMap<number, MediaTabRecord>,
  windowId: number | null,
  tabId: number | null | undefined,
): MediaTabRecord | null {
  if (typeof tabId !== 'number') return null;

  const record = records.get(tabId);
  if (!record?.state.hasMedia) return null;
  if (windowId !== null && record.windowId !== windowId) return null;

  return record;
}

/**
 * Choose the media tab the player bar should control for a window.
 *
 * The bar (and the video mirror hanging off it) has to stay put while the user
 * is watching something: sites all over the web autoplay muted clips, and each
 * one used to outrank the tab actually being watched simply by starting more
 * recently. So the order is:
 *
 * 1. The tab the user picked, for as long as it has media. Nothing below
 *    overrides an explicit choice; while that tab has no media (between videos,
 *    say) the rest applies and the pick resumes when its media comes back.
 * 2. The window's foreground tab, when it is playing unmuted — the user looking
 *    at a tab that is making noise is the one unambiguous hand-off signal.
 * 3. The remembered target, while it still has media and either is playing or
 *    nothing else is (so a paused tab doesn't hold the bar hostage).
 * 4. Otherwise the historical rule: playing beats paused, newest beats older.
 *
 * Returns null when nothing in the window has media. Pure so it can be unit
 * tested.
 */
export function pickActiveMediaTabId(
  records: ReadonlyMap<number, MediaTabRecord>,
  windowId: number | null,
  options: PickActiveMediaOptions = {},
): number | null {
  const {
    pinnedTabId = null,
    currentTabId = null,
    activeTabId = null,
  } = options;

  if (candidateRecord(records, windowId, pinnedTabId)) return pinnedTabId;

  const foreground = candidateRecord(records, windowId, activeTabId);
  if (
    foreground &&
    activeTabId !== currentTabId &&
    foreground.state.isPlaying &&
    !foreground.state.muted &&
    foreground.state.volume > 0
  ) {
    return activeTabId;
  }

  const current = candidateRecord(records, windowId, currentTabId);
  if (current) {
    const otherIsPlaying = [...records].some(
      ([tabId, record]) =>
        tabId !== currentTabId &&
        record.state.hasMedia &&
        record.state.isPlaying &&
        (windowId === null || record.windowId === windowId),
    );
    if (current.state.isPlaying || !otherIsPlaying) return currentTabId;
  }

  let bestId: number | null = null;
  let best: MediaTabRecord | null = null;

  for (const [tabId, record] of records) {
    if (!record.state.hasMedia) continue;
    if (windowId !== null && record.windowId !== windowId) continue;

    if (!best) {
      bestId = tabId;
      best = record;
      continue;
    }

    const candidatePlaying = record.state.isPlaying ? 1 : 0;
    const bestPlaying = best.state.isPlaying ? 1 : 0;
    if (
      candidatePlaying > bestPlaying ||
      (candidatePlaying === bestPlaying && record.seq > best.seq)
    ) {
      bestId = tabId;
      best = record;
    }
  }

  return bestId;
}

/** Resolve a tab's media state into the shape the player bar renders. */
export function buildActiveMedia(
  tabId: number,
  state: TabMediaState,
  faviconUrl: string,
  fallbackTitle: string,
): ActiveMedia {
  return {
    tabId,
    title: state.title.trim() || fallbackTitle,
    artist: state.artist,
    faviconUrl,
    isPlaying: state.isPlaying,
    hasVideo: state.hasVideo,
    videoProtected: state.videoProtected,
    canNext: state.canNext,
    canPrev: state.canPrev,
    volume: state.volume,
    muted: state.muted,
  };
}

function mediaStateEqual(a: TabMediaState, b: TabMediaState): boolean {
  return (
    a.hasMedia === b.hasMedia &&
    a.isPlaying === b.isPlaying &&
    a.hasVideo === b.hasVideo &&
    a.videoProtected === b.videoProtected &&
    a.canNext === b.canNext &&
    a.canPrev === b.canPrev &&
    a.volume === b.volume &&
    a.muted === b.muted &&
    a.title === b.title &&
    a.artist === b.artist
  );
}

/**
 * In-memory registry of per-tab media state. Lost on service-worker restart;
 * content scripts re-report when their pages resume. Tracks recency so the
 * player bar can follow the most recently played tab, and the source the user
 * picked for each window so it doesn't have to guess.
 */
export class MediaRegistry {
  private readonly records = new Map<number, MediaTabRecord>();
  private readonly selections = new Map<string, number>();
  private readonly pins = new Map<string, number>();
  private seqCounter = 0;

  /**
   * Record a tab's latest media state, dropping tabs that no longer have media.
   * Returns true when the stored state changed (so the caller can broadcast).
   */
  update(
    tabId: number,
    windowId: number | null,
    state: TabMediaState,
  ): boolean {
    if (!state.hasMedia) return this.remove(tabId);

    const previous = this.records.get(tabId);
    const startedPlaying = state.isPlaying && !previous?.state.isPlaying;
    const seq = startedPlaying
      ? ++this.seqCounter
      : previous?.seq ?? ++this.seqCounter;

    const changed =
      !previous ||
      previous.windowId !== windowId ||
      !mediaStateEqual(previous.state, state);

    this.records.set(tabId, { windowId, state, seq });
    return changed;
  }

  /**
   * Drop a tab's media record, for a tab that is still open (it navigated, or
   * reported that its media is gone). A pick of that tab is kept, so the bar
   * returns to it once the next page reports media.
   */
  remove(tabId: number): boolean {
    for (const [key, selected] of this.selections) {
      if (selected === tabId) this.selections.delete(key);
    }
    return this.records.delete(tabId);
  }

  /**
   * Drop everything about a tab that no longer exists, including a pick of it.
   * Returns true when anything was stored for it.
   */
  forget(tabId: number): boolean {
    let changed = this.remove(tabId);
    for (const [key, pinned] of this.pins) {
      if (pinned !== tabId) continue;
      this.pins.delete(key);
      changed = true;
    }
    return changed;
  }

  /**
   * Chrome swapped a tab for one with a new id (Memory Saver discarding it).
   * The old media record is stale, but a pick of the tab follows it to the new
   * id. Returns true when anything changed.
   */
  replaceTab(removedTabId: number, addedTabId: number): boolean {
    let changed = this.remove(removedTabId);
    for (const [key, pinned] of this.pins) {
      if (pinned !== removedTabId) continue;
      this.pins.set(key, addedTabId);
      changed = true;
    }
    return changed;
  }

  get(tabId: number): MediaTabRecord | undefined {
    return this.records.get(tabId);
  }

  /** The tab the player bar last settled on for this window, if any. */
  getSelection(windowId: number | null): number | null {
    return this.selections.get(selectionKey(windowId)) ?? null;
  }

  /**
   * Remember (or clear) the player-bar target for a window. Returns true when
   * the stored value changed, so the caller can skip a redundant persist.
   */
  select(windowId: number | null, tabId: number | null): boolean {
    const key = selectionKey(windowId);
    const previous = this.selections.get(key) ?? null;
    if (previous === tabId) return false;

    if (tabId === null) this.selections.delete(key);
    else this.selections.set(key, tabId);

    return true;
  }

  /** The tab the user picked as this window's source, if any. */
  getPin(windowId: number | null): number | null {
    return this.pins.get(selectionKey(windowId)) ?? null;
  }

  /**
   * Pick (or, with null, stop picking) the source for a window. Returns true
   * when the stored value changed, so the caller can skip a redundant persist.
   */
  pin(windowId: number | null, tabId: number | null): boolean {
    const key = selectionKey(windowId);
    const previous = this.pins.get(key) ?? null;
    if (previous === tabId) return false;

    if (tabId === null) this.pins.delete(key);
    else this.pins.set(key, tabId);

    return true;
  }

  getRecords(): ReadonlyMap<number, MediaTabRecord> {
    return this.records;
  }

  /**
   * Tab ids with media in a window (every window when null), most recently
   * started first, for the player bar's source picker. Ordered by recency
   * rather than by what's playing so the list doesn't reshuffle on each pause.
   */
  sourceTabIds(windowId: number | null): number[] {
    return [...this.records]
      .filter(
        ([, record]) =>
          record.state.hasMedia &&
          (windowId === null || record.windowId === windowId),
      )
      .sort(([, a], [, b]) => b.seq - a.seq)
      .map(([tabId]) => tabId);
  }

  /** Tab ids with a video, for the per-row picture-in-picture button. */
  videoTabIds(): Set<number> {
    const ids = new Set<number>();
    for (const [tabId, record] of this.records) {
      if (record.state.hasVideo) ids.add(tabId);
    }
    return ids;
  }

  /** Playback of every tab with media, for the per-row play/pause button. */
  playbackByTabId(): Map<number, MediaPlayback> {
    const playback = new Map<number, MediaPlayback>();
    for (const [tabId, record] of this.records) {
      playback.set(tabId, record.state.isPlaying ? 'playing' : 'paused');
    }
    return playback;
  }

  /**
   * Snapshot for persistence. The MV3 service worker is torn down after idle, so
   * a steadily-playing tab (which fires no media events) would otherwise leave
   * the rebuilt worker with an empty registry until the user interacts again.
   */
  serialize(): SerializedMediaRegistry {
    return {
      records: [...this.records.entries()],
      seq: this.seqCounter,
      selections: [...this.selections.entries()],
      pins: [...this.pins.entries()],
    };
  }

  /** Restore a snapshot produced by {@link serialize}. Ignores malformed input. */
  hydrate(data: SerializedMediaRegistry | undefined | null): void {
    if (!data || !Array.isArray(data.records)) return;
    this.records.clear();
    for (const [tabId, record] of data.records) {
      this.records.set(tabId, record);
    }
    this.selections.clear();
    if (Array.isArray(data.selections)) {
      for (const [key, tabId] of data.selections) {
        this.selections.set(key, tabId);
      }
    }
    this.pins.clear();
    if (Array.isArray(data.pins)) {
      for (const [key, tabId] of data.pins) {
        this.pins.set(key, tabId);
      }
    }
    if (typeof data.seq === 'number') this.seqCounter = data.seq;
  }
}
