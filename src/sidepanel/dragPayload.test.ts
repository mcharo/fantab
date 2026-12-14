import { describe, expect, it } from 'vitest';
import {
  FANTAB_TABS_MIME,
  readTabDragData,
  setTabDragData,
  type DragTabPayload,
} from './dragPayload';

class FakeDataTransfer {
  private store = new Map<string, string>();
  setData(type: string, value: string): void {
    this.store.set(type, value);
  }
  getData(type: string): string {
    return this.store.get(type) ?? '';
  }
}

function makeDt(): DataTransfer {
  return new FakeDataTransfer() as unknown as DataTransfer;
}

describe('drag payload round trip', () => {
  it('carries url + custom title through the fantab type', () => {
    const dt = makeDt();
    const tabs: DragTabPayload[] = [
      { url: 'https://a.example/', title: 'My A' },
      { url: 'https://b.example/path' },
    ];
    setTabDragData(dt, tabs);

    expect(dt.getData('text/uri-list')).toBe(
      'https://a.example/\r\nhttps://b.example/path',
    );
    expect(readTabDragData(dt)).toEqual([
      { url: 'https://a.example/', title: 'My A' },
      { url: 'https://b.example/path', title: undefined },
    ]);
  });

  it('carries the live tab id so a sibling fantab can move the tab itself', () => {
    const dt = makeDt();
    setTabDragData(dt, [
      { url: 'https://a.example/', tabId: 42 },
      { url: 'https://pin.example/', title: 'A pin' },
    ]);

    expect(readTabDragData(dt)).toEqual([
      { url: 'https://a.example/', title: undefined, tabId: 42 },
      { url: 'https://pin.example/', title: 'A pin', tabId: undefined },
    ]);
    // The id is fantab's business only; link consumers just get urls.
    expect(dt.getData('text/uri-list')).not.toContain('42');
  });

  it('ignores a tab id that is not an integer', () => {
    const dt = makeDt();
    dt.setData(
      FANTAB_TABS_MIME,
      JSON.stringify([
        { url: 'https://a.example/', tabId: '42' },
        { url: 'https://b.example/', tabId: 1.5 },
      ]),
    );

    expect(readTabDragData(dt).map((item) => item.tabId)).toEqual([
      undefined,
      undefined,
    ]);
  });

  it('drops non-http urls from the exported payload but keeps the drag valid', () => {
    const dt = makeDt();
    setTabDragData(dt, [{ url: 'chrome://newtab/', title: 'New Tab' }]);

    expect(dt.getData(FANTAB_TABS_MIME)).toBe('');
    expect(dt.getData('text/plain')).toBe('New Tab');
    expect(readTabDragData(dt)).toEqual([]);
  });
});

describe('readTabDragData fallbacks', () => {
  it('parses a text/uri-list, ignoring comments and non-http lines', () => {
    const dt = makeDt();
    dt.setData(
      'text/uri-list',
      '# a comment\r\nhttps://a.example/\r\njavascript:alert(1)\r\nhttps://b.example/',
    );

    expect(readTabDragData(dt)).toEqual([
      { url: 'https://a.example/' },
      { url: 'https://b.example/' },
    ]);
  });

  it('parses a single http url from text/plain', () => {
    const dt = makeDt();
    dt.setData('text/plain', '  https://x.example/  ');
    expect(readTabDragData(dt)).toEqual([{ url: 'https://x.example/' }]);
  });

  it('returns nothing for non-url text', () => {
    const dt = makeDt();
    dt.setData('text/plain', 'just some text');
    expect(readTabDragData(dt)).toEqual([]);
  });
});
