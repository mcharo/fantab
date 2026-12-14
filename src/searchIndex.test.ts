import { describe, expect, it } from 'vitest';
import { buildSearchIndex, searchEntryMatchesQuery } from './searchIndex';
import { DEFAULT_SPACE_ID, type StoredStateV8 } from './types';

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

const state: StoredStateV8 = {
  version: 8,
  activeSpaceByWindowId: { default: DEFAULT_SPACE_ID, '1': DEFAULT_SPACE_ID },
  lastActiveTabBySpace: {},
  spaces: [
    {
      id: DEFAULT_SPACE_ID,
      name: 'Home',
      icon: 'circle',
      createdAt: 1,
      order: 0,
      groups: [],
      homePins: [
        {
          id: 'home-pin',
          homeUrl: 'https://mail.example/',
          alias: 'Mail',
          faviconUrl: '',
          instances: [],
          lastKnownUrl: null,
          lastKnownTitle: null,
          createdAt: 1,
          order: 0,
        },
      ],
    },
    {
      id: 'work',
      name: 'Work',
      icon: 'briefcase',
      createdAt: 1,
      order: 1,
      groups: [],
      homePins: [
        {
          id: 'open-pin',
          homeUrl: 'https://tracker.example/',
          alias: 'Tracker',
          faviconUrl: '',
          instances: [
            {
              tabId: 30,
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
        {
          id: 'closed-pin',
          homeUrl: 'https://wiki.example/',
          alias: 'Wiki',
          faviconUrl: '',
          instances: [],
          lastKnownUrl: null,
          lastKnownTitle: null,
          createdAt: 1,
          order: 1,
        },
      ],
    },
  ],
  tabAliases: { '21': 'Spec' },
  tabSpaces: {
    '10': DEFAULT_SPACE_ID,
    '20': 'work',
    '21': 'work',
    '30': 'work',
    '40': DEFAULT_SPACE_ID,
    '50': DEFAULT_SPACE_ID,
  },
  tabGroupMembership: {},
};

const tabs = [
  // In the panel already: this window, active space.
  tab({ id: 10, url: 'https://here.example/', title: 'Here' }),
  // This window, another space.
  tab({ id: 20, index: 1, url: 'https://docs.example/', title: 'Docs' }),
  tab({ id: 21, index: 2, url: 'https://spec.example/', title: 'Untitled' }),
  // Another space's pin, open in this window.
  tab({ id: 30, index: 3, url: 'https://tracker.example/board', title: 'Board' }),
  // Another window, same (active) space.
  tab({ id: 40, windowId: 2, url: 'https://elsewhere.example/', title: 'Elsewhere' }),
  tab({ id: 50, windowId: 1, index: 4, url: BLANK }),
];

describe('buildSearchIndex', () => {
  const index = buildSearchIndex({ state, tabs, windowId: 1, blankUrl: BLANK });

  it('lists tabs outside the panel, with where they live', () => {
    expect(index.filter((entry) => entry.homePinId === null)).toEqual([
      {
        key: 'x:tab:20',
        tabId: 20,
        homePinId: null,
        windowId: 1,
        spaceId: 'work',
        spaceName: 'Work',
        spaceIcon: 'briefcase',
        title: 'Docs',
        url: 'https://docs.example/',
        otherWindow: false,
      },
      {
        key: 'x:tab:21',
        tabId: 21,
        homePinId: null,
        windowId: 1,
        spaceId: 'work',
        spaceName: 'Work',
        spaceIcon: 'briefcase',
        title: 'Spec',
        url: 'https://spec.example/',
        otherWindow: false,
      },
      {
        key: 'x:tab:40',
        tabId: 40,
        homePinId: null,
        windowId: 2,
        spaceId: DEFAULT_SPACE_ID,
        spaceName: 'Home',
        spaceIcon: 'circle',
        title: 'Elsewhere',
        url: 'https://elsewhere.example/',
        otherWindow: true,
      },
    ]);
  });

  it("lists other spaces' pins once each, open or closed", () => {
    expect(index.filter((entry) => entry.homePinId !== null)).toEqual([
      {
        key: 'x:pin:open-pin',
        tabId: 30,
        homePinId: 'open-pin',
        windowId: 1,
        spaceId: 'work',
        spaceName: 'Work',
        spaceIcon: 'briefcase',
        title: 'Tracker',
        url: 'https://tracker.example/board',
        otherWindow: false,
      },
      {
        key: 'x:pin:closed-pin',
        tabId: null,
        homePinId: 'closed-pin',
        windowId: null,
        spaceId: 'work',
        spaceName: 'Work',
        spaceIcon: 'briefcase',
        title: 'Wiki',
        url: 'https://wiki.example/',
        otherWindow: false,
      },
    ]);
  });

  it("leaves out the panel's own rows and the placeholder", () => {
    const keys = index.map((entry) => entry.key);

    expect(keys).not.toContain('x:tab:10');
    expect(keys).not.toContain('x:tab:50');
    expect(keys).not.toContain('x:pin:home-pin');
  });
});

describe('searchEntryMatchesQuery', () => {
  const [entry] = buildSearchIndex({ state, tabs, windowId: 1, blankUrl: BLANK });

  it('matches on title, url or space name, case-insensitively', () => {
    expect(searchEntryMatchesQuery(entry, 'DOCS')).toBe(true);
    expect(searchEntryMatchesQuery(entry, 'docs.example')).toBe(true);
    expect(searchEntryMatchesQuery(entry, 'work')).toBe(true);
    expect(searchEntryMatchesQuery(entry, 'nothing')).toBe(false);
  });

  it('matches nothing for an empty query', () => {
    expect(searchEntryMatchesQuery(entry, '  ')).toBe(false);
  });
});
