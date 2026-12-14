import { describe, expect, it } from 'vitest';
import {
  closedTabsForSpace,
  formatShortAge,
  normalizeClosedTabs,
  pushClosedTab,
  removeClosedTab,
  type ClosedTab,
} from './recentlyClosed';

function closed(overrides: Partial<ClosedTab> & { id: string }): ClosedTab {
  return {
    url: `https://example.com/${overrides.id}`,
    title: `Title ${overrides.id}`,
    alias: null,
    spaceId: 'work',
    groupId: null,
    windowId: 1,
    index: 0,
    closedAt: 1,
    ...overrides,
  };
}

describe('pushClosedTab', () => {
  it('puts the newest entry first and caps the list', () => {
    const list = [closed({ id: 'a' }), closed({ id: 'b' })];

    const result = pushClosedTab(list, closed({ id: 'c' }), 2);

    expect(result.map((entry) => entry.id)).toEqual(['c', 'a']);
  });

  it('replaces an older entry for the same url in the same space', () => {
    const list = [
      closed({ id: 'a', url: 'https://same.example/' }),
      closed({ id: 'b', url: 'https://same.example/', spaceId: 'home' }),
    ];

    const result = pushClosedTab(
      list,
      closed({ id: 'c', url: 'https://same.example/' }),
    );

    expect(result.map((entry) => entry.id)).toEqual(['c', 'b']);
  });
});

describe('removeClosedTab', () => {
  it('drops the entry by id', () => {
    const list = [closed({ id: 'a' }), closed({ id: 'b' })];

    expect(removeClosedTab(list, 'a').map((entry) => entry.id)).toEqual(['b']);
  });
});

describe('closedTabsForSpace', () => {
  it('lists one space, newest first, labelled by alias then title then url', () => {
    const list = [
      closed({ id: 'a', closedAt: 1, alias: 'Renamed' }),
      closed({ id: 'b', closedAt: 3 }),
      closed({ id: 'c', closedAt: 2, title: '' }),
      closed({ id: 'd', closedAt: 9, spaceId: 'home' }),
    ];

    expect(closedTabsForSpace(list, 'work')).toEqual([
      { id: 'b', url: 'https://example.com/b', title: 'Title b', closedAt: 3 },
      {
        id: 'c',
        url: 'https://example.com/c',
        title: 'https://example.com/c',
        closedAt: 2,
      },
      { id: 'a', url: 'https://example.com/a', title: 'Renamed', closedAt: 1 },
    ]);
  });

  it('honours the limit', () => {
    const list = [
      closed({ id: 'a', closedAt: 1 }),
      closed({ id: 'b', closedAt: 2 }),
    ];

    expect(closedTabsForSpace(list, 'work', 1).map((entry) => entry.id)).toEqual(
      ['b'],
    );
  });
});

describe('normalizeClosedTabs', () => {
  it('drops malformed entries and fills missing optional fields', () => {
    const result = normalizeClosedTabs([
      null,
      { id: 'no-url', spaceId: 'work', closedAt: 1 },
      { id: 'a', url: 'https://a.example/', spaceId: 'work', closedAt: 5 },
    ]);

    expect(result).toEqual([
      {
        id: 'a',
        url: 'https://a.example/',
        title: '',
        alias: null,
        spaceId: 'work',
        groupId: null,
        windowId: -1,
        index: -1,
        closedAt: 5,
      },
    ]);
  });

  it('treats anything but an array as empty', () => {
    expect(normalizeClosedTabs(undefined)).toEqual([]);
    expect(normalizeClosedTabs({})).toEqual([]);
  });
});

describe('formatShortAge', () => {
  it('uses the largest whole unit', () => {
    const now = 10 * 24 * 60 * 60 * 1000;

    expect(formatShortAge(now - 20 * 1000, now)).toBe('now');
    expect(formatShortAge(now - 12 * 60 * 1000, now)).toBe('12m');
    expect(formatShortAge(now - 3 * 60 * 60 * 1000, now)).toBe('3h');
    expect(formatShortAge(now - 5 * 24 * 60 * 60 * 1000, now)).toBe('5d');
    expect(formatShortAge(now + 1000, now)).toBe('now');
  });
});
