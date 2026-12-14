import type { ClosedTabSummary } from './recentlyClosed';

export const STORAGE_VERSION = 8;
export const DEFAULT_SPACE_ID = 'default';
export const DEFAULT_SPACE_ICON: SpaceIconId = 'circle';

export type SpaceIconId =
  | 'circle'
  | 'diamond'
  | 'spark'
  | 'briefcase'
  | 'book'
  | 'code'
  | 'bolt'
  | 'moon'
  | 'sun'
  | 'heart'
  | 'grid'
  | 'compass';

/**
 * A space's icon: either a built-in {@link SpaceIconId} or a single emoji
 * character. Emoji never collide with the ascii icon ids, so the two are
 * distinguished at render time via `isSpaceIconId`.
 */
export type SpaceIcon = SpaceIconId | (string & {});

export interface HomePinInstance {
  tabId: number;
  /**
   * Chrome window currently containing the tab. Null is used only while a
   * legacy or restored binding is waiting to be reconciled with live tabs.
   */
  windowId: number | null;
  lastKnownUrl: string | null;
  lastKnownTitle: string | null;
}

export interface HomePin {
  id: string;
  homeUrl: string;
  alias: string;
  /**
   * Whether {@link alias} is a user-chosen rename rather than the title captured
   * automatically when the pin was created. Only a custom alias is carried over
   * when a pin is converted back into a live tab (unpinning a folder, or moving
   * an open pin into an unpinned folder) — otherwise the live tab keeps tracking
   * its own title. Absent on pins created before this was tracked (treated as
   * non-custom).
   */
  aliasCustom?: boolean;
  faviconUrl: string;
  /** Machine-local live bindings, with at most one instance per window. */
  instances: HomePinInstance[];
  lastKnownUrl: string | null;
  lastKnownTitle: string | null;
  createdAt: number;
  order: number;
  /** Id of the pinned {@link FantabGroup} this pin belongs to, or null/loose. */
  groupId?: string | null;
}

/**
 * A fantab-owned tab group. Used for both pinned groups (members are home pins,
 * persistent) and unpinned groups (members are live tabs, ephemeral). Replaces
 * Chrome's native tab groups entirely within the side panel.
 */
export interface FantabGroup {
  id: string;
  title: string;
  /** Pinned groups hold home pins and persist; unpinned groups hold live tabs. */
  pinned: boolean;
  collapsed: boolean;
  /**
   * "Peek" is a third folder state layered on `collapsed`: set when a folder is
   * collapsed while one of its tabs is active. A peeking folder keeps showing
   * its last-active member even after focus moves elsewhere (the member is
   * resolved at render time from `lastAccessed`). Machine-local, like
   * `collapsed`.
   */
  peek?: boolean;
  order: number;
  createdAt: number;
}

export interface Space {
  id: string;
  name: string;
  icon: SpaceIcon;
  homePins: HomePin[];
  /** Tab groups owned by this space (both pinned and unpinned). */
  groups?: FantabGroup[];
  createdAt: number;
  order: number;
}

export interface StoredStateV8 {
  version: typeof STORAGE_VERSION;
  activeSpaceByWindowId: Record<string, string>;
  lastActiveTabBySpace: Record<string, number>;
  spaces: Space[];
  tabAliases: Record<string, string>;
  tabSpaces: Record<string, string>;
  /** Unpinned-group membership for live tabs: tabId -> group id. */
  tabGroupMembership?: Record<string, string>;
}

export type SpaceSummary = {
  id: string;
  name: string;
  icon: SpaceIcon;
  order: number;
};

export interface PanelTab {
  key: string;
  tabId: number | null;
  homePinId: string | null;
  windowId: number | null;
  index: number;
  /**
   * Position of this row within its section's unified order scale: a home pin's
   * `order` for the pinned section, a live tab's strip `index` for the unpinned
   * section. Used to interleave loose rows with folders.
   */
  order: number;
  /** Id of the fantab group this row belongs to, or null when loose. */
  groupId: string | null;
  url: string;
  homeUrl: string | null;
  title: string;
  faviconUrl: string;
  alias: string | null;
  displayName: string;
  pageTitle: string;
  isActive: boolean;
  isAudible: boolean;
  isMuted: boolean;
  /**
   * The tab has a video that can go picture-in-picture, playing or paused.
   * Doesn't follow playback, so pausing doesn't reshuffle the row's controls.
   */
  hasVideo: boolean;
  /**
   * Playback of the tab's media, when it has any the user is consuming (see
   * src/mediaEligibility.ts); null for no media or only incidental media. Drives
   * the row's hover play/pause button.
   */
  mediaPlayback: MediaPlayback | null;
  isNativePinned: boolean;
  /**
   * Chrome unloaded the tab to save memory (Memory Saver, or "Sleep tab"); it
   * reloads when activated. Shown dimmed.
   */
  isDiscarded: boolean;
  isHomePin: boolean;
  isOpen: boolean;
  atHome: boolean;
  status: string | null;
  /**
   * `chrome.tabs.Tab.lastAccessed` (ms since epoch); 0 when never activated or
   * not open. Used to resolve a collapsed folder's "last active" peek member.
   */
  lastAccessed: number;
}

export type MediaPlayback = 'playing' | 'paused';

/** Transport actions the side panel can ask a tab's content script to run. */
export type MediaCommand = 'play' | 'pause' | 'nexttrack' | 'previoustrack';

/**
 * Snapshot of a tab's media playback, reported by the content script. Combines
 * DOM media-element facts (volume, muted, playing video) with the page's
 * MediaSession capabilities (next/previous track) relayed by the media bridge.
 */
export interface TabMediaState {
  /**
   * The page has media the user is consuming: an element they've heard or
   * started, or a media session standing in for one. Incidental media (muted
   * previews, unplayed or short clips) doesn't count.
   */
  hasMedia: boolean;
  /** Something (audio or video) is actively playing. */
  isPlaying: boolean;
  /** A visible, ready `<video>` exists, so picture-in-picture can be offered. */
  hasVideo: boolean;
  /**
   * That video is DRM-protected (it has `mediaKeys`), so it can go
   * picture-in-picture but can't be captured for the side panel's mirror.
   */
  videoProtected: boolean;
  /** The site registered a MediaSession `nexttrack` handler. */
  canNext: boolean;
  /** The site registered a MediaSession `previoustrack` handler. */
  canPrev: boolean;
  /** Volume of the primary media element, 0-1. */
  volume: number;
  /** Whether the primary media element is muted. */
  muted: boolean;
  /** MediaSession metadata title, when provided. */
  title: string;
  /** MediaSession metadata artist, when provided. */
  artist: string;
}

/**
 * A tab's media as the side panel's player bar shows it, resolved against its
 * tab for a label and favicon. Describes both the source the bar controls and
 * the others offered in its source picker.
 */
export interface ActiveMedia {
  tabId: number;
  title: string;
  artist: string;
  faviconUrl: string;
  isPlaying: boolean;
  hasVideo: boolean;
  /** See {@link TabMediaState.videoProtected}. */
  videoProtected: boolean;
  canNext: boolean;
  canPrev: boolean;
  volume: number;
  muted: boolean;
}

/**
 * A search hit outside the panel's own list: a tab in another space or window,
 * or another space's home pin. See src/searchIndex.ts.
 */
export interface SearchEntry {
  key: string;
  /** The live tab to focus, or null for a pin that isn't open in this window. */
  tabId: number | null;
  homePinId: string | null;
  windowId: number | null;
  spaceId: string;
  spaceName: string;
  spaceIcon: SpaceIcon;
  title: string;
  url: string;
  /** The tab lives in a different window from the panel that's searching. */
  otherWindow: boolean;
}

export interface PanelGroup {
  id: string;
  title: string;
  collapsed: boolean;
  /** See {@link FantabGroup.peek}. */
  peek: boolean;
  pinned: boolean;
  /**
   * Anchor position on the section's order scale (the minimum `order` of its
   * members), used to slot the folder block among loose rows.
   */
  order: number;
  tabs: PanelTab[];
}

/**
 * A draggable unit within a section, used to express reorder operations: a
 * folder block, a loose home pin (pinned section), or a loose live tab
 * (unpinned section).
 */
export type SectionUnitRef =
  | { kind: 'folder'; groupId: string }
  | { kind: 'pin'; homePinId: string }
  | { kind: 'tab'; tabId: number };

export interface PanelState {
  windowId: number | null;
  activeTabId: number | null;
  activeSpaceId: string;
  spaces: SpaceSummary[];
  /** Loose home pins not assigned to any pinned group. */
  homePins: PanelTab[];
  /** Persistent groups of home pins, shown in the pinned section. */
  pinnedGroups: PanelGroup[];
  /** Ephemeral groups of live tabs, shown in the unpinned section. */
  unpinnedGroups: PanelGroup[];
  /** Loose live tabs not in any group. */
  ungroupedTabs: PanelTab[];
  /** The media source the player bar controls, or null when nothing is playing. */
  activeMedia: ActiveMedia | null;
  /**
   * Every tab in the window with media, most recently started first, for the
   * player bar's source picker. Includes {@link activeMedia}.
   */
  mediaSources: ActiveMedia[];
  /**
   * Whether {@link activeMedia} is the source the user picked, as opposed to the
   * one the bar chose to follow on its own.
   */
  mediaSourcePinned: boolean;
  /** Tabs recently closed in the active space, newest first. */
  recentlyClosed: ClosedTabSummary[];
}
