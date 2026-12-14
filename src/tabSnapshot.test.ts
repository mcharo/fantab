import { describe, expect, it } from 'vitest';
import {
  buildTabSnapshot,
  createEmptySnapshot,
  dropRestoredClosedTabs,
  EMPTY_RESTORE_PROGRESS,
  RESTORE_HEAL_MS,
  restorableSnapshot,
  restoreTabsFromSnapshot,
  retireClosedWindows,
  toPersistedSnapshot,
  type SnapshotTab,
  type TabSnapshot,
} from './tabSnapshot';
import { DEFAULT_SPACE_ID, type Space, type StoredStateV8 } from './types';

const WORK = 'work';
const BLANK = 'chrome-extension://fantab/blank.html';

function tab(overrides: Partial<chrome.tabs.Tab>): chrome.tabs.Tab {
  return {
    active: false,
    highlighted: false,
    incognito: false,
    index: 0,
    pinned: false,
    selected: false,
    windowId: 1,
    ...overrides,
  } as chrome.tabs.Tab;
}

function space(overrides: Partial<Space> & { id: string }): Space {
  return {
    name: overrides.id,
    icon: 'circle',
    homePins: [],
    groups: [],
    createdAt: 1,
    order: 0,
    ...overrides,
  };
}

function makeState(overrides: Partial<StoredStateV8> = {}): StoredStateV8 {
  return {
    version: 8,
    activeSpaceByWindowId: { default: DEFAULT_SPACE_ID },
    lastActiveTabBySpace: {},
    spaces: [
      space({ id: DEFAULT_SPACE_ID }),
      space({ id: WORK, order: 1 }),
    ],
    tabAliases: {},
    tabSpaces: {},
    tabGroupMembership: {},
    ...overrides,
  };
}

function entry(overrides: Partial<SnapshotTab> & { tabId: number }): SnapshotTab {
  return {
    windowId: 1,
    index: 0,
    url: `https://example.com/${overrides.tabId}`,
    spaceId: WORK,
    alias: null,
    groupId: null,
    ...overrides,
  };
}

function snapshot(overrides: Partial<TabSnapshot> = {}): TabSnapshot {
  return { ...createEmptySnapshot(), ...overrides };
}

describe('buildTabSnapshot', () => {
  it('records the space, alias and folder of each loose tab', () => {
    const state = makeState({
      activeSpaceByWindowId: { default: DEFAULT_SPACE_ID, '1': WORK },
      lastActiveTabBySpace: { '1:work': 11, '9:work': 99 },
      spaces: [
        space({ id: DEFAULT_SPACE_ID }),
        space({
          id: WORK,
          order: 1,
          groups: [
            {
              id: 'g1',
              title: 'Research',
              pinned: false,
              collapsed: true,
              order: 0,
              createdAt: 5,
            },
          ],
        }),
      ],
      tabSpaces: { '11': WORK, '12': DEFAULT_SPACE_ID },
      tabAliases: { '11': 'Docs' },
      tabGroupMembership: { '11': 'g1' },
    });

    const result = buildTabSnapshot({
      state,
      tabs: [
        tab({ id: 12, index: 1, url: 'https://b.example/', title: 'B' }),
        tab({ id: 11, index: 0, url: 'https://a.example/', title: 'A' }),
      ],
    });

    expect(result.tabs).toEqual([
      {
        tabId: 11,
        windowId: 1,
        index: 0,
        url: 'https://a.example/',
        title: 'A',
        spaceId: WORK,
        alias: 'Docs',
        groupId: 'g1',
      },
      {
        tabId: 12,
        windowId: 1,
        index: 1,
        url: 'https://b.example/',
        title: 'B',
        spaceId: DEFAULT_SPACE_ID,
        alias: null,
        groupId: null,
      },
    ]);
    expect(result.groups).toEqual([
      {
        id: 'g1',
        spaceId: WORK,
        title: 'Research',
        collapsed: true,
        order: 0,
        createdAt: 5,
      },
    ]);
    expect(result.activeSpaceByWindowId).toEqual({ '1': WORK });
    // Only windows that still exist keep their remembered tab.
    expect(result.lastActiveTabBySpace).toEqual({ '1:work': 11 });
  });

  it('leaves out home-pin tabs, placeholders and unassigned tabs', () => {
    const state = makeState({
      spaces: [
        space({
          id: DEFAULT_SPACE_ID,
          homePins: [
            {
              id: 'pin-1',
              homeUrl: 'https://mail.example/',
              alias: 'Mail',
              faviconUrl: '',
              instances: [
                {
                  tabId: 1,
                  windowId: 1,
                  lastKnownUrl: null,
                  lastKnownTitle: null,
                },
              ],
              lastKnownUrl: null,
              lastKnownTitle: null,
              createdAt: 1,
              order: 0,
            },
          ],
        }),
      ],
      tabSpaces: { '1': DEFAULT_SPACE_ID, '2': DEFAULT_SPACE_ID },
    });

    const result = buildTabSnapshot({
      state,
      blankUrl: BLANK,
      tabs: [
        tab({ id: 1, url: 'https://mail.example/' }),
        tab({ id: 2, url: BLANK }),
        tab({ id: 3, url: 'https://unassigned.example/' }),
      ],
    });

    expect(result.tabs).toEqual([]);
  });

  it('strips titles from the persisted copy', () => {
    const persisted = toPersistedSnapshot(
      snapshot({
        tabs: [entry({ tabId: 1, title: 'Live' })],
        closedWindows: [
          {
            windowId: 7,
            closedAt: 1,
            tabs: [entry({ tabId: 2, windowId: 7, title: 'Closed' })],
            groups: [],
            activeSpaceId: null,
            lastActiveTabBySpace: {},
          },
        ],
      }),
    );

    expect('title' in persisted.tabs[0]).toBe(false);
    expect('title' in persisted.closedWindows[0].tabs[0]).toBe(false);
  });
});

describe('restoreTabsFromSnapshot', () => {
  it('re-applies space, alias and folder to tabs restored under new ids', () => {
    const state = makeState({
      // What a reconcile leaves behind after a restart: the old ids pruned, the
      // restored tabs parked in the default space, the empty folder dropped.
      tabSpaces: { '101': DEFAULT_SPACE_ID, '102': DEFAULT_SPACE_ID },
    });
    const source = snapshot({
      tabs: [
        entry({ tabId: 11, url: 'https://a.example/', alias: 'Docs', groupId: 'g1' }),
        entry({ tabId: 12, index: 1, url: 'https://b.example/' }),
      ],
      groups: [
        {
          id: 'g1',
          spaceId: WORK,
          title: 'Research',
          collapsed: true,
          order: 0,
          createdAt: 5,
        },
      ],
      activeSpaceByWindowId: { '1': WORK },
      lastActiveTabBySpace: { '1:work': 12 },
    });

    const result = restoreTabsFromSnapshot(
      state,
      source,
      [
        tab({ id: 101, windowId: 50, index: 0, url: 'https://a.example/' }),
        tab({ id: 102, windowId: 50, index: 1, url: 'https://b.example/' }),
      ],
      EMPTY_RESTORE_PROGRESS,
      { now: 1000 },
    );

    expect(result.pending).toBe(0);
    expect(result.progress.mapped).toEqual({ '11': 101, '12': 102 });
    expect(result.progress.windows).toEqual({ '1': 50 });
    expect(result.state.tabSpaces).toEqual({ '101': WORK, '102': WORK });
    expect(result.state.tabAliases).toEqual({ '101': 'Docs' });
    expect(result.state.tabGroupMembership).toEqual({ '101': 'g1' });
    expect(result.state.activeSpaceByWindowId['50']).toBe(WORK);
    expect(result.state.lastActiveTabBySpace).toEqual({ '50:work': 102 });
    expect(
      result.state.spaces.find((candidate) => candidate.id === WORK)?.groups,
    ).toEqual([
      {
        id: 'g1',
        title: 'Research',
        pinned: false,
        collapsed: true,
        peek: false,
        order: 0,
        createdAt: 5,
      },
    ]);
  });

  it('leaves tabs that kept their id alone', () => {
    const state = makeState({
      tabSpaces: { '11': DEFAULT_SPACE_ID },
      tabAliases: { '11': 'Renamed since' },
    });
    const source = snapshot({
      tabs: [entry({ tabId: 11, url: 'https://a.example/', alias: 'Docs' })],
      activeSpaceByWindowId: { '1': DEFAULT_SPACE_ID },
    });

    const result = restoreTabsFromSnapshot(
      state,
      source,
      [tab({ id: 11, url: 'https://a.example/' })],
      EMPTY_RESTORE_PROGRESS,
      { now: 1000 },
    );

    expect(result.pending).toBe(0);
    expect(result.progress.mapped).toEqual({ '11': 11 });
    expect(result.state).toBe(state);
  });

  it('keeps tabs from one old window together in one new window', () => {
    const state = makeState();
    const source = snapshot({
      tabs: [
        // Window 1: a unique url plus a duplicate url.
        entry({ tabId: 1, windowId: 1, index: 0, url: 'https://one.example/' }),
        entry({
          tabId: 2,
          windowId: 1,
          index: 1,
          url: 'https://dup.example/',
          alias: 'From one',
          spaceId: WORK,
        }),
        // Window 2: a unique url plus the same duplicate url.
        entry({ tabId: 3, windowId: 2, index: 0, url: 'https://two.example/' }),
        entry({
          tabId: 4,
          windowId: 2,
          index: 1,
          url: 'https://dup.example/',
          alias: 'From two',
          spaceId: DEFAULT_SPACE_ID,
        }),
      ],
    });

    // The new windows come back in the opposite order.
    const result = restoreTabsFromSnapshot(
      state,
      source,
      [
        tab({ id: 201, windowId: 60, index: 0, url: 'https://two.example/' }),
        tab({ id: 202, windowId: 60, index: 1, url: 'https://dup.example/' }),
        tab({ id: 301, windowId: 70, index: 0, url: 'https://one.example/' }),
        tab({ id: 302, windowId: 70, index: 1, url: 'https://dup.example/' }),
      ],
      EMPTY_RESTORE_PROGRESS,
      { now: 1000 },
    );

    expect(result.progress.windows).toEqual({ '1': 70, '2': 60 });
    expect(result.state.tabAliases).toEqual({
      '302': 'From one',
      '202': 'From two',
    });
    expect(result.state.tabSpaces['302']).toBe(WORK);
    expect(result.state.tabSpaces['202']).toBe(DEFAULT_SPACE_ID);
  });

  it('picks up tabs that arrive in a later pass without rematching', () => {
    const state = makeState();
    const source = snapshot({
      tabs: [
        entry({ tabId: 11, index: 0, url: 'https://a.example/', alias: 'A' }),
        entry({ tabId: 12, index: 1, url: 'https://b.example/', alias: 'B' }),
      ],
    });

    const first = restoreTabsFromSnapshot(
      state,
      source,
      [tab({ id: 101, windowId: 50, index: 0, url: 'https://a.example/' })],
      EMPTY_RESTORE_PROGRESS,
      { now: 1000 },
    );
    expect(first.pending).toBe(1);
    expect(first.state.tabAliases).toEqual({ '101': 'A' });

    const second = restoreTabsFromSnapshot(
      first.state,
      source,
      [
        tab({ id: 101, windowId: 50, index: 0, url: 'https://a.example/' }),
        tab({ id: 102, windowId: 50, index: 1, url: 'https://b.example/' }),
      ],
      first.progress,
      { now: 1200 },
    );
    expect(second.pending).toBe(0);
    expect(second.progress.mapped).toEqual({ '11': 101, '12': 102 });
    expect(second.state.tabAliases).toEqual({ '101': 'A', '102': 'B' });
  });

  it('heals an overwritten save shortly after matching, then stops', () => {
    const state = makeState();
    const source = snapshot({
      tabs: [entry({ tabId: 11, url: 'https://a.example/', alias: 'A' })],
    });
    const liveTabs = [
      tab({ id: 101, windowId: 50, url: 'https://a.example/' }),
    ];

    const first = restoreTabsFromSnapshot(
      state,
      source,
      liveTabs,
      EMPTY_RESTORE_PROGRESS,
      { now: 1000 },
    );
    expect(first.progress.healUntil).toBe(1000 + RESTORE_HEAL_MS);

    // A stale reconcile wrote the pre-restore state back.
    const clobbered = makeState({ tabSpaces: { '101': DEFAULT_SPACE_ID } });
    const healed = restoreTabsFromSnapshot(
      clobbered,
      source,
      liveTabs,
      first.progress,
      { now: 1500 },
    );
    expect(healed.state.tabSpaces['101']).toBe(WORK);
    expect(healed.state.tabAliases['101']).toBe('A');

    // Once the heal window has passed, a later change is the user's to keep.
    const userMoved = makeState({ tabSpaces: { '101': DEFAULT_SPACE_ID } });
    const later = restoreTabsFromSnapshot(
      userMoved,
      source,
      liveTabs,
      healed.progress,
      { now: 1000 + RESTORE_HEAL_MS + 1 },
    );
    expect(later.state).toBe(userMoved);
  });

  it('never claims home-pin tabs, placeholders or excluded tabs', () => {
    const state = makeState({
      spaces: [
        space({
          id: DEFAULT_SPACE_ID,
          homePins: [
            {
              id: 'pin-1',
              homeUrl: 'https://a.example/',
              alias: 'A',
              faviconUrl: '',
              instances: [
                {
                  tabId: 101,
                  windowId: 50,
                  lastKnownUrl: null,
                  lastKnownTitle: null,
                },
              ],
              lastKnownUrl: null,
              lastKnownTitle: null,
              createdAt: 1,
              order: 0,
            },
          ],
        }),
        space({ id: WORK, order: 1 }),
      ],
    });
    const source = snapshot({
      tabs: [
        entry({ tabId: 11, url: 'https://a.example/' }),
        entry({ tabId: 12, url: BLANK }),
        entry({ tabId: 13, url: 'https://c.example/' }),
      ],
    });

    const result = restoreTabsFromSnapshot(
      state,
      source,
      [
        tab({ id: 101, windowId: 50, url: 'https://a.example/' }),
        tab({ id: 102, windowId: 50, url: BLANK }),
        tab({ id: 103, windowId: 50, url: 'https://c.example/' }),
      ],
      EMPTY_RESTORE_PROGRESS,
      { blankUrl: BLANK, excludeTabIds: new Set([103]), now: 1000 },
    );

    expect(result.pending).toBe(3);
    expect(result.state).toBe(state);
  });

  it('skips bindings whose space no longer exists', () => {
    const state = makeState();
    const source = snapshot({
      tabs: [
        entry({ tabId: 11, url: 'https://a.example/', spaceId: 'deleted' }),
      ],
      activeSpaceByWindowId: { '1': 'deleted' },
    });

    const result = restoreTabsFromSnapshot(
      state,
      source,
      [tab({ id: 101, windowId: 50, url: 'https://a.example/' })],
      EMPTY_RESTORE_PROGRESS,
      { now: 1000 },
    );

    expect(result.pending).toBe(0);
    expect(result.state).toBe(state);
  });
});

describe('closed windows', () => {
  const previous = snapshot({
    tabs: [
      entry({ tabId: 1, windowId: 1, url: 'https://kept.example/' }),
      entry({ tabId: 2, windowId: 1, index: 1, url: 'https://closed-alone.example/' }),
      entry({ tabId: 3, windowId: 2, url: 'https://gone.example/', groupId: 'g1' }),
      entry({ tabId: 4, windowId: 2, index: 1, url: 'https://moved.example/' }),
    ],
    groups: [
      {
        id: 'g1',
        spaceId: WORK,
        title: 'Research',
        collapsed: false,
        order: 0,
        createdAt: 5,
      },
    ],
    activeSpaceByWindowId: { '1': DEFAULT_SPACE_ID, '2': WORK },
    lastActiveTabBySpace: { '1:default': 1, '2:work': 3 },
  });

  it('retires a vanished window and drops tabs closed on their own', () => {
    const result = retireClosedWindows(
      previous,
      [
        tab({ id: 1, windowId: 1, url: 'https://kept.example/' }),
        // Tab 4 was dragged into window 1 before window 2 closed.
        tab({ id: 4, windowId: 1, index: 1, url: 'https://moved.example/' }),
        // A tab the snapshot has never seen stays unknown to it.
        tab({ id: 9, windowId: 1, index: 2, url: 'https://new.example/' }),
      ],
      5000,
    );

    expect(result.tabs.map((item) => item.tabId)).toEqual([1, 4]);
    expect(result.closedWindows).toEqual([
      {
        windowId: 2,
        closedAt: 5000,
        tabs: [previous.tabs[2]],
        groups: previous.groups,
        activeSpaceId: WORK,
        lastActiveTabBySpace: { '2:work': 3 },
      },
    ]);
  });

  it('keeps only the most recently closed windows', () => {
    let current = previous;
    current = retireClosedWindows(
      current,
      [tab({ id: 1, windowId: 1, url: 'https://kept.example/' })],
      1000,
      1,
    );
    current = {
      ...current,
      tabs: [
        ...current.tabs,
        entry({ tabId: 7, windowId: 3, url: 'https://later.example/' }),
      ],
    };
    current = retireClosedWindows(
      current,
      [tab({ id: 1, windowId: 1, url: 'https://kept.example/' })],
      2000,
      1,
    );

    expect(current.closedWindows.map((closed) => closed.windowId)).toEqual([3]);
  });

  it('restores a reopened window from its closed entries only', () => {
    const frozen = retireClosedWindows(
      previous,
      [
        tab({ id: 1, windowId: 1, url: 'https://kept.example/' }),
        tab({ id: 2, windowId: 1, index: 1, url: 'https://closed-alone.example/' }),
        tab({ id: 4, windowId: 1, index: 2, url: 'https://moved.example/' }),
      ],
      5000,
    );
    const view = restorableSnapshot(frozen, 'closed-windows');
    expect(view.tabs.map((item) => item.tabId)).toEqual([3]);

    const state = makeState({ tabSpaces: { '1': DEFAULT_SPACE_ID } });
    const result = restoreTabsFromSnapshot(
      state,
      view,
      [
        tab({ id: 1, windowId: 1, url: 'https://kept.example/' }),
        tab({ id: 301, windowId: 80, url: 'https://gone.example/' }),
      ],
      EMPTY_RESTORE_PROGRESS,
      {
        excludeTabIds: new Set(frozen.tabs.map((item) => item.tabId)),
        now: 6000,
      },
    );

    expect(result.pending).toBe(0);
    expect(result.state.tabSpaces['301']).toBe(WORK);
    expect(result.state.tabGroupMembership).toEqual({ '301': 'g1' });
    expect(result.state.activeSpaceByWindowId['80']).toBe(WORK);
    expect(result.state.lastActiveTabBySpace['80:work']).toBe(301);

    expect(
      dropRestoredClosedTabs(frozen, result.progress.mapped).closedWindows,
    ).toEqual([]);
  });

  it('prefers the tabs open at the last capture over older closed windows', () => {
    const source = snapshot({
      tabs: [
        entry({ tabId: 20, windowId: 5, url: 'https://same.example/', alias: 'Current' }),
      ],
      closedWindows: [
        {
          windowId: 2,
          closedAt: 100,
          tabs: [
            entry({ tabId: 3, windowId: 2, url: 'https://same.example/', alias: 'Stale' }),
          ],
          groups: [],
          activeSpaceId: null,
          lastActiveTabBySpace: {},
        },
      ],
    });

    const result = restoreTabsFromSnapshot(
      makeState(),
      restorableSnapshot(source, 'all'),
      [tab({ id: 101, windowId: 50, url: 'https://same.example/' })],
      EMPTY_RESTORE_PROGRESS,
      { now: 1000 },
    );

    expect(result.state.tabAliases).toEqual({ '101': 'Current' });
    expect(result.pending).toBe(1);
  });
});
