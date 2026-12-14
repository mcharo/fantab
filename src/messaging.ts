import type { SectionUnitRef, SpaceIcon, TabMediaState } from './types';

export interface WindowScopedPayload {
  windowId?: number | null;
}

export interface GetPanelStateMessage {
  action: 'GET_PANEL_STATE';
  payload: WindowScopedPayload;
}

export interface CreateTabMessage {
  action: 'CREATE_TAB';
  payload: WindowScopedPayload;
}

/**
 * Bring dropped items into the target window's active space. An item naming a
 * live tab in another window of this profile (a row dragged over from that
 * window's fantab) moves the real tab, keeping its page state and custom title;
 * anything else (a link dropped from a page, a pin, a tab from another profile)
 * opens its url as a new tab, optionally applying a custom title (alias).
 */
export interface OpenUrlsMessage {
  action: 'OPEN_URLS';
  payload: {
    items: { url: string; alias?: string; tabId?: number }[];
  } & WindowScopedPayload;
}

/**
 * Move live tabs into another window (or a new one), landing in that window's
 * active space. Focus follows the tabs, as with Chrome's own "Move tab to
 * another window". Home-pin tabs are skipped: a pin opens in any window already.
 */
export interface MoveTabsToWindowMessage {
  action: 'MOVE_TABS_TO_WINDOW';
  payload: {
    tabIds: number[];
    target: number | 'new';
  } & WindowScopedPayload;
}

/**
 * Activate a tab wherever it lives: switch its window to the tab's space, make
 * it the active tab, and focus that window. Used by search results that point
 * outside the panel's own list.
 */
export interface FocusTabMessage {
  action: 'FOCUS_TAB';
  payload: { tabId: number } & WindowScopedPayload;
}

/** Everything search can reach beyond the panel's own list. */
export interface GetSearchIndexMessage {
  action: 'GET_SEARCH_INDEX';
  payload: WindowScopedPayload;
}

export interface ReloadTabsMessage {
  action: 'RELOAD_TABS';
  payload: { tabIds: number[] } & WindowScopedPayload;
}

/** Duplicate tabs; each copy keeps its original's space, title and folder. */
export interface DuplicateTabsMessage {
  action: 'DUPLICATE_TABS';
  payload: { tabIds: number[] } & WindowScopedPayload;
}

/** Unload tabs from memory (they reload when next activated). */
export interface DiscardTabsMessage {
  action: 'DISCARD_TABS';
  payload: { tabIds: number[] } & WindowScopedPayload;
}

/**
 * Reopen a recently closed tab in the space it was closed from, restoring its
 * custom title and folder. With no id, reopens the active space's most recent.
 */
export interface ReopenClosedTabMessage {
  action: 'REOPEN_CLOSED_TAB';
  payload: { id?: string } & WindowScopedPayload;
}

export interface ClearRecentlyClosedMessage {
  action: 'CLEAR_RECENTLY_CLOSED';
  payload: WindowScopedPayload;
}

/**
 * Roll back the last destructive change (removing pins, deleting a space or a
 * pinned folder), if it's still the most recent change. A no-op otherwise.
 */
export interface UndoMessage {
  action: 'UNDO';
  payload: WindowScopedPayload;
}

export interface ActivateTabMessage {
  action: 'ACTIVATE_TAB';
  payload: { tabId: number } & WindowScopedPayload;
}

export interface CloseTabMessage {
  action: 'CLOSE_TAB';
  payload: { tabId: number } & WindowScopedPayload;
}

export interface CloseTabsMessage {
  action: 'CLOSE_TABS';
  payload: { tabIds: number[] } & WindowScopedPayload;
}

/**
 * Move focus off a set of tabs about to be deferred-closed, without removing
 * them. Used by "Close all" so the soon-to-close active tab isn't left in front
 * during the restore window.
 */
export interface PreserveCloseFocusMessage {
  action: 'PRESERVE_CLOSE_FOCUS';
  payload: { tabIds: number[] } & WindowScopedPayload;
}

/**
 * Reorder a unit (folder, loose home pin, or loose live tab) so it lands
 * immediately before/after a target unit within the same section. The pinned
 * section rewrites home-pin order; the unpinned section moves live tabs in the
 * real browser strip.
 */
export interface ReorderSectionMessage {
  action: 'REORDER_SECTION';
  payload: {
    dragged: SectionUnitRef;
    target: SectionUnitRef;
    position: 'before' | 'after';
  } & WindowScopedPayload;
}

export interface SetTabMutedMessage {
  action: 'SET_TAB_MUTED';
  payload: { tabId: number; muted: boolean } & WindowScopedPayload;
}

/**
 * Pick the tab the player bar controls for the window, overriding the tab it
 * would follow on its own. A null tabId returns the bar to following playback.
 */
export interface SelectMediaSourceMessage {
  action: 'SELECT_MEDIA_SOURCE';
  payload: { tabId: number | null } & WindowScopedPayload;
}

export interface CreateHomePinMessage {
  action: 'CREATE_HOME_PIN';
  payload: { tabId: number } & WindowScopedPayload;
}

export interface CreateHomePinsMessage {
  action: 'CREATE_HOME_PINS';
  payload: { tabIds: number[] } & WindowScopedPayload;
}

export interface RemoveHomePinMessage {
  action: 'REMOVE_HOME_PIN';
  payload: { homePinId: string } & WindowScopedPayload;
}

export interface RemoveHomePinsMessage {
  action: 'REMOVE_HOME_PINS';
  payload: { homePinIds: string[] } & WindowScopedPayload;
}

export interface EditHomePinUrlMessage {
  action: 'EDIT_HOME_PIN_URL';
  payload: { homePinId: string; homeUrl: string } & WindowScopedPayload;
}

export interface RenameTabAliasMessage {
  action: 'RENAME_TAB_ALIAS';
  payload: {
    tabId?: number;
    homePinId?: string;
    alias: string;
  } & WindowScopedPayload;
}

export interface GoHomeMessage {
  action: 'GO_HOME';
  payload: { homePinId: string } & WindowScopedPayload;
}

export interface ReopenHomePinMessage {
  action: 'REOPEN_HOME_PIN';
  payload: { homePinId: string } & WindowScopedPayload;
}

export interface MoveTabToSpaceMessage {
  action: 'MOVE_TAB_TO_SPACE';
  payload: {
    spaceId: string;
    tabId?: number;
    homePinId?: string;
  } & WindowScopedPayload;
}

/**
 * Move a selection of live tabs and/or home pins to another space in one pass.
 * Live tabs leave any (now cross-space) unpinned group; home pins keep their
 * data but become loose in the destination.
 */
export interface MoveTabsToSpaceMessage {
  action: 'MOVE_TABS_TO_SPACE';
  payload: {
    spaceId: string;
    tabIds: number[];
    homePinIds: string[];
  } & WindowScopedPayload;
}

/**
 * Move an entire folder to another space, carrying its members with it: a
 * pinned folder's home pins, or an unpinned folder's live tabs. The folder
 * stays intact in the destination space.
 */
export interface MoveGroupToSpaceMessage {
  action: 'MOVE_GROUP_TO_SPACE';
  payload: {
    groupId: string;
    spaceId: string;
  } & WindowScopedPayload;
}

export interface ExportSpaceDataMessage {
  action: 'EXPORT_SPACE_DATA';
  payload: WindowScopedPayload;
}

export interface ImportSpaceDataMessage {
  action: 'IMPORT_SPACE_DATA';
  payload: { data: string } & WindowScopedPayload;
}

export interface ResetSpaceDataMessage {
  action: 'RESET_SPACE_DATA';
  payload: WindowScopedPayload;
}

export interface SwitchSpaceMessage {
  action: 'SWITCH_SPACE';
  payload: { spaceId: string } & WindowScopedPayload;
}

export interface SwitchSpaceByIndexMessage {
  action: 'SWITCH_SPACE_BY_INDEX';
  payload: { index: number } & WindowScopedPayload;
}

export interface CreateSpaceMessage {
  action: 'CREATE_SPACE';
  payload: { name: string; icon?: SpaceIcon } & WindowScopedPayload;
}

export interface RenameSpaceMessage {
  action: 'RENAME_SPACE';
  payload: { spaceId: string; name: string } & WindowScopedPayload;
}

export interface UpdateSpaceMessage {
  action: 'UPDATE_SPACE';
  payload: {
    spaceId: string;
    name?: string;
    icon?: SpaceIcon;
  } & WindowScopedPayload;
}

export interface DeleteSpaceMessage {
  action: 'DELETE_SPACE';
  payload: { spaceId: string } & WindowScopedPayload;
}

/** Reorder a space so it lands immediately before/after another in the dock. */
export interface ReorderSpacesMessage {
  action: 'REORDER_SPACES';
  payload: {
    spaceId: string;
    targetSpaceId: string;
    position: 'before' | 'after';
  } & WindowScopedPayload;
}

/**
 * Create a fantab group from a selection. A selection that includes any home
 * pins (or mixes pins and tabs) becomes a pinned group; a selection of only
 * live tabs becomes an unpinned group.
 */
export interface CreateGroupMessage {
  action: 'CREATE_GROUP';
  payload: {
    tabIds: number[];
    homePinIds: string[];
    title?: string;
  } & WindowScopedPayload;
}

export interface UpdateGroupMessage {
  action: 'UPDATE_GROUP';
  payload: {
    groupId: string;
    title?: string;
    collapsed?: boolean;
    peek?: boolean;
  } & WindowScopedPayload;
}

export interface MoveToGroupMessage {
  action: 'MOVE_TO_GROUP';
  payload: {
    groupId: string;
    tabId?: number;
    homePinId?: string;
  } & WindowScopedPayload;
}

export interface RemoveFromGroupMessage {
  action: 'REMOVE_FROM_GROUP';
  payload: { tabId?: number; homePinId?: string } & WindowScopedPayload;
}

/**
 * Move a selection of live tabs and/or home pins into a folder. The folder's
 * type drives conversions: a pinned folder pins live tabs as home pins; an
 * unpinned folder turns open home pins into live tabs (closed pins are skipped).
 */
export interface MoveMembersToGroupMessage {
  action: 'MOVE_MEMBERS_TO_GROUP';
  payload: {
    groupId: string;
    tabIds: number[];
    homePinIds: string[];
  } & WindowScopedPayload;
}

/** Remove a selection of live tabs and/or home pins from their folders. */
export interface RemoveMembersFromGroupMessage {
  action: 'REMOVE_MEMBERS_FROM_GROUP';
  payload: {
    tabIds: number[];
    homePinIds: string[];
  } & WindowScopedPayload;
}

export interface PinGroupMessage {
  action: 'PIN_GROUP';
  payload: { groupId: string } & WindowScopedPayload;
}

export interface UnpinGroupMessage {
  action: 'UNPIN_GROUP';
  payload: { groupId: string } & WindowScopedPayload;
}

export interface OpenAllInGroupMessage {
  action: 'OPEN_ALL_IN_GROUP';
  payload: { groupId: string } & WindowScopedPayload;
}

export interface CloseGroupMessage {
  action: 'CLOSE_GROUP';
  payload: { groupId: string } & WindowScopedPayload;
}

/**
 * Remove a folder. An unpinned folder's tabs always stay open as loose tabs. A
 * pinned folder's pins are removed with it unless `keepMembers` is set, in
 * which case they stay as loose pins ("Ungroup").
 */
export interface DeleteGroupMessage {
  action: 'DELETE_GROUP';
  payload: { groupId: string; keepMembers?: boolean } & WindowScopedPayload;
}

export interface LinkRoutingPolicy {
  isHomePin: boolean;
  homeUrl: string | null;
}

export interface GetLinkRoutingPolicyMessage {
  action: 'GET_LINK_ROUTING_POLICY';
  payload: Record<string, never>;
}

export interface OpenExternalLinkFromHomePinMessage {
  action: 'OPEN_EXTERNAL_LINK_FROM_HOME_PIN';
  payload: { url: string };
}

export interface LinkRoutingPolicyUpdatedMessage {
  action: 'LINK_ROUTING_POLICY_UPDATED';
  payload: LinkRoutingPolicy;
}

export interface OpenExternalLinkFromHomePinResponse {
  opened: boolean;
}

export interface PanelStateUpdatedMessage {
  action: 'PANEL_STATE_UPDATED';
  payload: Record<string, never>;
}

/**
 * Fire-and-forget report from a content script describing the tab's current
 * media playback (playing state, volume, track metadata, and whether the page
 * supports next/previous track), so the panel can offer picture-in-picture and
 * drive the player bar. Carries no response.
 */
export interface MediaStateChangedMessage {
  action: 'MEDIA_STATE_CHANGED';
  payload: { state: TabMediaState };
}

/**
 * Background -> content script: report the tab's media state now, even if it
 * hasn't changed since the last report. Sent after the background drops a tab's
 * media record on a URL change.
 */
export interface RequestMediaReportMessage {
  action: 'REQUEST_MEDIA_REPORT';
  payload: Record<string, never>;
}

export interface UrlCopiedMessage {
  action: 'URL_COPIED';
  payload: { tabId: number };
}

/** Background -> panel: the search shortcut fired for this window. */
export interface FocusSearchMessage {
  action: 'FOCUS_SEARCH';
  payload: { windowId: number };
}

/**
 * Session-storage key the background sets when the search shortcut has to open
 * the panel first: a panel that wasn't loaded yet misses the broadcast, so it
 * checks this on mount instead. Holds `{ windowId, at }`.
 */
export const PENDING_SEARCH_FOCUS_KEY = 'pendingSearchFocus';

export interface ExportSpaceDataResponse {
  filename: string;
  data: string;
}

export type RequestMessage =
  | GetPanelStateMessage
  | CreateTabMessage
  | OpenUrlsMessage
  | MoveTabsToWindowMessage
  | FocusTabMessage
  | GetSearchIndexMessage
  | ReloadTabsMessage
  | DuplicateTabsMessage
  | DiscardTabsMessage
  | ReopenClosedTabMessage
  | ClearRecentlyClosedMessage
  | UndoMessage
  | ActivateTabMessage
  | CloseTabMessage
  | CloseTabsMessage
  | PreserveCloseFocusMessage
  | ReorderSectionMessage
  | SetTabMutedMessage
  | SelectMediaSourceMessage
  | CreateHomePinMessage
  | CreateHomePinsMessage
  | RemoveHomePinMessage
  | RemoveHomePinsMessage
  | EditHomePinUrlMessage
  | RenameTabAliasMessage
  | GoHomeMessage
  | ReopenHomePinMessage
  | MoveTabToSpaceMessage
  | MoveTabsToSpaceMessage
  | MoveGroupToSpaceMessage
  | ExportSpaceDataMessage
  | ImportSpaceDataMessage
  | ResetSpaceDataMessage
  | SwitchSpaceMessage
  | SwitchSpaceByIndexMessage
  | CreateSpaceMessage
  | RenameSpaceMessage
  | UpdateSpaceMessage
  | DeleteSpaceMessage
  | ReorderSpacesMessage
  | CreateGroupMessage
  | UpdateGroupMessage
  | MoveToGroupMessage
  | MoveMembersToGroupMessage
  | RemoveFromGroupMessage
  | RemoveMembersFromGroupMessage
  | PinGroupMessage
  | UnpinGroupMessage
  | OpenAllInGroupMessage
  | CloseGroupMessage
  | DeleteGroupMessage;

export type ContentRequestMessage =
  | GetLinkRoutingPolicyMessage
  | OpenExternalLinkFromHomePinMessage;

export type BroadcastMessage =
  | PanelStateUpdatedMessage
  | LinkRoutingPolicyUpdatedMessage
  | UrlCopiedMessage
  | FocusSearchMessage;

export type Message =
  | RequestMessage
  | ContentRequestMessage
  | BroadcastMessage
  | MediaStateChangedMessage;

/**
 * Requests that leave a pending undo in place: reads, navigation between
 * existing things, and tab-level actions that don't rewrite fantab's own data.
 * Any other request is a fresh edit, and undoing past it would silently discard
 * that edit — so it clears the pending undo instead. Shared so the panel can
 * drop its "Undo" prompt at the same moment the background drops the snapshot.
 */
export const UNDO_PRESERVING_ACTIONS: ReadonlySet<RequestMessage['action']> =
  new Set<RequestMessage['action']>([
    'GET_PANEL_STATE',
    'GET_SEARCH_INDEX',
    'ACTIVATE_TAB',
    'FOCUS_TAB',
    'CREATE_TAB',
    'CLOSE_TAB',
    'CLOSE_TABS',
    'PRESERVE_CLOSE_FOCUS',
    'SET_TAB_MUTED',
    'SELECT_MEDIA_SOURCE',
    'RELOAD_TABS',
    'DISCARD_TABS',
    'GO_HOME',
    'SWITCH_SPACE',
    'SWITCH_SPACE_BY_INDEX',
    'EXPORT_SPACE_DATA',
  ]);
