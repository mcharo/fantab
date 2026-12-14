import { describe, expect, it } from 'vitest';
import {
  buildActiveMedia,
  MediaRegistry,
  pickActiveMediaTabId,
  type MediaTabRecord,
} from './mediaRegistry';
import type { TabMediaState } from './types';

function mediaState(overrides: Partial<TabMediaState> = {}): TabMediaState {
  return {
    hasMedia: true,
    isPlaying: true,
    hasVideo: false,
    videoProtected: false,
    canNext: false,
    canPrev: false,
    volume: 1,
    muted: false,
    title: '',
    artist: '',
    ...overrides,
  };
}

function record(overrides: Partial<MediaTabRecord> = {}): MediaTabRecord {
  return {
    windowId: 1,
    seq: 1,
    state: mediaState(),
    ...overrides,
  };
}

describe('pickActiveMediaTabId', () => {
  it('returns null when nothing has media', () => {
    const records = new Map<number, MediaTabRecord>([
      [1, record({ state: mediaState({ hasMedia: false }) })],
    ]);

    expect(pickActiveMediaTabId(records, 1)).toBeNull();
  });

  it('picks the only media tab', () => {
    const records = new Map<number, MediaTabRecord>([[7, record()]]);

    expect(pickActiveMediaTabId(records, 1)).toBe(7);
  });

  it('prefers a currently-playing tab over a more recent paused one', () => {
    const records = new Map<number, MediaTabRecord>([
      [1, record({ seq: 1, state: mediaState({ isPlaying: true }) })],
      [2, record({ seq: 5, state: mediaState({ isPlaying: false }) })],
    ]);

    expect(pickActiveMediaTabId(records, 1)).toBe(1);
  });

  it('picks the most recently started among playing tabs', () => {
    const records = new Map<number, MediaTabRecord>([
      [1, record({ seq: 3, state: mediaState({ isPlaying: true }) })],
      [2, record({ seq: 8, state: mediaState({ isPlaying: true }) })],
    ]);

    expect(pickActiveMediaTabId(records, 1)).toBe(2);
  });

  it('picks the most recently played among paused tabs', () => {
    const records = new Map<number, MediaTabRecord>([
      [1, record({ seq: 2, state: mediaState({ isPlaying: false }) })],
      [2, record({ seq: 9, state: mediaState({ isPlaying: false }) })],
    ]);

    expect(pickActiveMediaTabId(records, 1)).toBe(2);
  });

  it('only considers tabs in the target window', () => {
    const records = new Map<number, MediaTabRecord>([
      [1, record({ windowId: 2, seq: 9 })],
      [2, record({ windowId: 1, seq: 1 })],
    ]);

    expect(pickActiveMediaTabId(records, 1)).toBe(2);
  });

  it('considers every window when windowId is null', () => {
    const records = new Map<number, MediaTabRecord>([
      [1, record({ windowId: 2, seq: 9 })],
      [2, record({ windowId: 1, seq: 1 })],
    ]);

    expect(pickActiveMediaTabId(records, null)).toBe(1);
  });

  it('keeps the current tab when a background tab starts playing', () => {
    const records = new Map<number, MediaTabRecord>([
      [1, record({ seq: 1, state: mediaState({ isPlaying: true }) })],
      [2, record({ seq: 9, state: mediaState({ isPlaying: true }) })],
    ]);

    expect(pickActiveMediaTabId(records, 1, { currentTabId: 1 })).toBe(1);
  });

  it('keeps a paused current tab while nothing else is playing', () => {
    const records = new Map<number, MediaTabRecord>([
      [1, record({ seq: 1, state: mediaState({ isPlaying: false }) })],
      [2, record({ seq: 9, state: mediaState({ isPlaying: false }) })],
    ]);

    expect(pickActiveMediaTabId(records, 1, { currentTabId: 1 })).toBe(1);
  });

  it('yields from a paused current tab to a playing one', () => {
    const records = new Map<number, MediaTabRecord>([
      [1, record({ seq: 9, state: mediaState({ isPlaying: false }) })],
      [2, record({ seq: 1, state: mediaState({ isPlaying: true }) })],
    ]);

    expect(pickActiveMediaTabId(records, 1, { currentTabId: 1 })).toBe(2);
  });

  it('hands off to the foreground tab when it plays unmuted', () => {
    const records = new Map<number, MediaTabRecord>([
      [1, record({ seq: 9, state: mediaState({ isPlaying: true }) })],
      [2, record({ seq: 1, state: mediaState({ isPlaying: true }) })],
    ]);

    expect(
      pickActiveMediaTabId(records, 1, { currentTabId: 1, activeTabId: 2 }),
    ).toBe(2);
  });

  it('ignores a foreground tab autoplaying muted', () => {
    const records = new Map<number, MediaTabRecord>([
      [1, record({ seq: 1, state: mediaState({ isPlaying: true }) })],
      [
        2,
        record({ seq: 9, state: mediaState({ isPlaying: true, muted: true }) }),
      ],
    ]);

    expect(
      pickActiveMediaTabId(records, 1, { currentTabId: 1, activeTabId: 2 }),
    ).toBe(1);
  });

  it('ignores a foreground tab playing at zero volume', () => {
    const records = new Map<number, MediaTabRecord>([
      [1, record({ seq: 1, state: mediaState({ isPlaying: true }) })],
      [
        2,
        record({ seq: 9, state: mediaState({ isPlaying: true, volume: 0 }) }),
      ],
    ]);

    expect(
      pickActiveMediaTabId(records, 1, { currentTabId: 1, activeTabId: 2 }),
    ).toBe(1);
  });

  it('ignores a foreground tab that is merely paused with media', () => {
    const records = new Map<number, MediaTabRecord>([
      [1, record({ seq: 1, state: mediaState({ isPlaying: true }) })],
      [2, record({ seq: 9, state: mediaState({ isPlaying: false }) })],
    ]);

    expect(
      pickActiveMediaTabId(records, 1, { currentTabId: 1, activeTabId: 2 }),
    ).toBe(1);
  });

  it('falls back to the usual rules when the current tab is gone', () => {
    const records = new Map<number, MediaTabRecord>([
      [2, record({ seq: 9, state: mediaState({ isPlaying: true }) })],
    ]);

    expect(pickActiveMediaTabId(records, 1, { currentTabId: 1 })).toBe(2);
  });

  it('ignores a current tab from another window', () => {
    const records = new Map<number, MediaTabRecord>([
      [1, record({ windowId: 2, seq: 9, state: mediaState({ isPlaying: true }) })],
      [2, record({ windowId: 1, seq: 1, state: mediaState({ isPlaying: true }) })],
    ]);

    expect(pickActiveMediaTabId(records, 1, { currentTabId: 1 })).toBe(2);
  });

  it('stays on the picked tab over a foreground tab playing unmuted', () => {
    const records = new Map<number, MediaTabRecord>([
      [1, record({ seq: 1, state: mediaState({ isPlaying: true }) })],
      [2, record({ seq: 9, state: mediaState({ isPlaying: true }) })],
    ]);

    expect(
      pickActiveMediaTabId(records, 1, {
        pinnedTabId: 1,
        currentTabId: 1,
        activeTabId: 2,
      }),
    ).toBe(1);
  });

  it('stays on a paused picked tab while another tab plays', () => {
    const records = new Map<number, MediaTabRecord>([
      [1, record({ seq: 1, state: mediaState({ isPlaying: false }) })],
      [2, record({ seq: 9, state: mediaState({ isPlaying: true }) })],
    ]);

    expect(
      pickActiveMediaTabId(records, 1, { pinnedTabId: 1, currentTabId: 2 }),
    ).toBe(1);
  });

  it('follows playback while the picked tab has no media', () => {
    const records = new Map<number, MediaTabRecord>([
      [2, record({ seq: 1, state: mediaState({ isPlaying: true }) })],
      [3, record({ seq: 9, state: mediaState({ isPlaying: true }) })],
    ]);

    expect(
      pickActiveMediaTabId(records, 1, { pinnedTabId: 1, currentTabId: 2 }),
    ).toBe(2);
  });

  it('ignores a picked tab that now lives in another window', () => {
    const records = new Map<number, MediaTabRecord>([
      [1, record({ windowId: 2, seq: 9, state: mediaState({ isPlaying: true }) })],
      [2, record({ windowId: 1, seq: 1, state: mediaState({ isPlaying: true }) })],
    ]);

    expect(pickActiveMediaTabId(records, 1, { pinnedTabId: 1 })).toBe(2);
  });
});

describe('MediaRegistry', () => {
  it('drops tabs that report no media and reports the removal', () => {
    const registry = new MediaRegistry();
    registry.update(1, 1, mediaState({ isPlaying: true }));

    expect(registry.update(1, 1, mediaState({ hasMedia: false }))).toBe(true);
    expect(registry.get(1)).toBeUndefined();
    // Already absent: no further change.
    expect(registry.update(2, 1, mediaState({ hasMedia: false }))).toBe(false);
  });

  it('follows the most recently started tab and falls back when it closes', () => {
    const registry = new MediaRegistry();
    registry.update(1, 1, mediaState({ isPlaying: true }));
    registry.update(2, 1, mediaState({ isPlaying: true }));

    // Newest playing tab wins.
    expect(pickActiveMediaTabId(registry.getRecords(), 1)).toBe(2);

    // It closes: fall back to the remaining playing tab.
    expect(registry.remove(2)).toBe(true);
    expect(pickActiveMediaTabId(registry.getRecords(), 1)).toBe(1);
  });

  it('hands control to the audible tab when the active one pauses', () => {
    const registry = new MediaRegistry();
    registry.update(1, 1, mediaState({ isPlaying: true }));
    registry.update(2, 1, mediaState({ isPlaying: true }));
    // Pause the newest; the still-playing older tab takes over.
    registry.update(2, 1, mediaState({ isPlaying: false }));

    expect(pickActiveMediaTabId(registry.getRecords(), 1)).toBe(1);
  });

  it('reports a change only when the stored state differs', () => {
    const registry = new MediaRegistry();
    expect(registry.update(1, 1, mediaState({ volume: 1 }))).toBe(true);
    expect(registry.update(1, 1, mediaState({ volume: 1 }))).toBe(false);
    expect(registry.update(1, 1, mediaState({ volume: 0.5 }))).toBe(true);
  });

  it('remembers a selection per window and reports only real changes', () => {
    const registry = new MediaRegistry();

    expect(registry.getSelection(1)).toBeNull();
    expect(registry.select(1, 7)).toBe(true);
    expect(registry.select(1, 7)).toBe(false);
    expect(registry.getSelection(1)).toBe(7);
    // Windows keep independent selections, including the "all windows" key.
    expect(registry.getSelection(2)).toBeNull();
    registry.select(null, 9);
    expect(registry.getSelection(null)).toBe(9);

    expect(registry.select(1, null)).toBe(true);
    expect(registry.getSelection(1)).toBeNull();
  });

  it('drops a selection when its tab is removed', () => {
    const registry = new MediaRegistry();
    registry.update(7, 1, mediaState({ isPlaying: true }));
    registry.select(1, 7);

    registry.remove(7);

    expect(registry.getSelection(1)).toBeNull();
  });

  it('remembers a picked source per window and reports only real changes', () => {
    const registry = new MediaRegistry();

    expect(registry.getPin(1)).toBeNull();
    expect(registry.pin(1, 7)).toBe(true);
    expect(registry.pin(1, 7)).toBe(false);
    expect(registry.getPin(1)).toBe(7);
    expect(registry.getPin(2)).toBeNull();

    expect(registry.pin(1, null)).toBe(true);
    expect(registry.getPin(1)).toBeNull();
  });

  it('keeps a pick while its tab is between pages, and returns to it', () => {
    const registry = new MediaRegistry();
    registry.update(1, 1, mediaState({ isPlaying: true }));
    registry.update(2, 1, mediaState({ isPlaying: true }));
    registry.pin(1, 1);
    registry.select(1, 1);

    // The picked tab navigates: its record goes, then its page reports none.
    registry.remove(1);
    registry.update(1, 1, mediaState({ hasMedia: false }));

    expect(registry.getPin(1)).toBe(1);
    const pick = () =>
      pickActiveMediaTabId(registry.getRecords(), 1, {
        pinnedTabId: registry.getPin(1),
        currentTabId: registry.getSelection(1),
      });
    expect(pick()).toBe(2);

    registry.select(1, 2);
    registry.update(1, 1, mediaState({ isPlaying: false }));
    expect(pick()).toBe(1);
  });

  it('drops a pick when its tab is forgotten', () => {
    const registry = new MediaRegistry();
    registry.update(7, 1, mediaState({ isPlaying: true }));
    registry.pin(1, 7);

    expect(registry.forget(7)).toBe(true);

    expect(registry.get(7)).toBeUndefined();
    expect(registry.getPin(1)).toBeNull();
    // Nothing left to drop.
    expect(registry.forget(7)).toBe(false);
  });

  it('forgets a picked tab that has no media record', () => {
    const registry = new MediaRegistry();
    registry.pin(1, 7);

    expect(registry.forget(7)).toBe(true);
    expect(registry.getPin(1)).toBeNull();
  });

  it('moves a pick to the id that replaced its tab', () => {
    const registry = new MediaRegistry();
    registry.update(7, 1, mediaState({ isPlaying: false }));
    registry.pin(1, 7);

    expect(registry.replaceTab(7, 12)).toBe(true);

    // The discarded tab's media is stale, but the pick follows the tab.
    expect(registry.get(7)).toBeUndefined();
    expect(registry.getPin(1)).toBe(12);
    expect(registry.replaceTab(3, 4)).toBe(false);
  });

  it("lists a window's media tabs, most recently started first", () => {
    const registry = new MediaRegistry();
    registry.update(1, 1, mediaState({ isPlaying: true }));
    registry.update(2, 1, mediaState({ isPlaying: false }));
    registry.update(3, 2, mediaState({ isPlaying: true }));
    registry.update(4, 1, mediaState({ isPlaying: true }));

    expect(registry.sourceTabIds(1)).toEqual([4, 2, 1]);
    expect(registry.sourceTabIds(null)).toEqual([4, 3, 2, 1]);

    // Pausing doesn't reorder; starting again moves a tab to the front.
    registry.update(4, 1, mediaState({ isPlaying: false }));
    expect(registry.sourceTabIds(1)).toEqual([4, 2, 1]);
    registry.update(2, 1, mediaState({ isPlaying: true }));
    expect(registry.sourceTabIds(1)).toEqual([2, 4, 1]);
  });

  it('reports a change when a video becomes protected', () => {
    const registry = new MediaRegistry();
    registry.update(1, 1, mediaState({ hasVideo: true }));

    expect(
      registry.update(1, 1, mediaState({ hasVideo: true, videoProtected: true })),
    ).toBe(true);
  });

  it('exposes tabs with a video, playing or paused, for the row buttons', () => {
    const registry = new MediaRegistry();
    registry.update(1, 1, mediaState({ hasVideo: true, isPlaying: true }));
    registry.update(2, 1, mediaState({ hasVideo: false }));
    registry.update(3, 1, mediaState({ hasVideo: true, isPlaying: false }));

    expect(registry.videoTabIds()).toEqual(new Set([1, 3]));
  });

  it('exposes each media tab\'s playback for the row play/pause buttons', () => {
    const registry = new MediaRegistry();
    registry.update(1, 1, mediaState({ isPlaying: true }));
    registry.update(2, 1, mediaState({ isPlaying: false }));
    registry.update(3, 1, mediaState({ hasMedia: false }));

    expect(registry.playbackByTabId()).toEqual(
      new Map([
        [1, 'playing'],
        [2, 'paused'],
      ]),
    );
  });
});

describe('MediaRegistry serialize/hydrate', () => {
  it('round-trips records and keeps the active selection', () => {
    const source = new MediaRegistry();
    source.update(1, 1, mediaState({ isPlaying: true }));
    source.update(2, 1, mediaState({ isPlaying: true }));

    const restored = new MediaRegistry();
    restored.hydrate(source.serialize());

    expect(pickActiveMediaTabId(restored.getRecords(), 1)).toBe(
      pickActiveMediaTabId(source.getRecords(), 1),
    );
    expect(restored.get(1)?.state.isPlaying).toBe(true);
  });

  it('round-trips the remembered player-bar selection', () => {
    const source = new MediaRegistry();
    source.update(1, 1, mediaState({ isPlaying: true }));
    source.select(1, 1);

    const restored = new MediaRegistry();
    restored.hydrate(source.serialize());

    expect(restored.getSelection(1)).toBe(1);
  });

  it('round-trips the picked source', () => {
    const source = new MediaRegistry();
    source.update(1, 1, mediaState({ isPlaying: true }));
    source.pin(1, 1);

    const restored = new MediaRegistry();
    restored.hydrate(source.serialize());

    expect(restored.getPin(1)).toBe(1);
  });

  it('continues the recency sequence after hydrating, so new plays win', () => {
    const source = new MediaRegistry();
    source.update(1, 1, mediaState({ isPlaying: true }));
    source.update(2, 1, mediaState({ isPlaying: true }));

    const restored = new MediaRegistry();
    restored.hydrate(source.serialize());
    // A freshly playing tab should outrank the restored ones.
    restored.update(3, 1, mediaState({ isPlaying: true }));

    expect(pickActiveMediaTabId(restored.getRecords(), 1)).toBe(3);
  });

  it('ignores missing or malformed snapshots', () => {
    const registry = new MediaRegistry();
    registry.update(1, 1, mediaState({ isPlaying: true }));

    registry.hydrate(undefined);
    registry.hydrate(null);
    registry.hydrate({} as never);

    // Existing state is untouched by malformed input.
    expect(registry.get(1)?.state.isPlaying).toBe(true);
  });
});

describe('buildActiveMedia', () => {
  it('carries playback fields through and keeps the metadata title', () => {
    const media = buildActiveMedia(
      5,
      mediaState({
        title: 'Track name',
        artist: 'Artist',
        isPlaying: true,
        canNext: true,
        canPrev: false,
        volume: 0.4,
        muted: true,
        hasVideo: true,
        videoProtected: true,
      }),
      'https://example.com/favicon.ico',
      'Tab title',
    );

    expect(media).toEqual({
      tabId: 5,
      title: 'Track name',
      artist: 'Artist',
      faviconUrl: 'https://example.com/favicon.ico',
      isPlaying: true,
      hasVideo: true,
      videoProtected: true,
      canNext: true,
      canPrev: false,
      volume: 0.4,
      muted: true,
    });
  });

  it('falls back to the provided title when metadata is blank', () => {
    const media = buildActiveMedia(5, mediaState({ title: '   ' }), '', 'Tab title');

    expect(media.title).toBe('Tab title');
  });
});
