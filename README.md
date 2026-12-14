# fantab

A Chrome side panel that replaces the tab strip as the place you manage tabs.
Tabs are organised into spaces, the ones you keep are pinned to a home URL, and
everything else stays loose until you close it.

## What it does

- **Spaces.** Separate sets of tabs (Work, Personal, a project) that you switch
  between from the dock at the bottom. Each window shows one space at a time.
  Drag a space in the dock to reorder it; drag a tab onto a space to move it
  there.
- **Home pins.** A pinned tab remembers its home URL. It stays in the list when
  closed, reopens with a click, and can snap back home after you wander off.
  Links that leave the pin's site open in a new tab instead of navigating the
  pin away.
- **Folders.** Group pins (kept) or loose tabs (gone when their tabs close).
  A tab opened from a tab in a folder joins that folder.
- **Rename anything.** A custom title follows the tab, including into another
  window.
- **Search everywhere.** `/` searches this space, then every other space and
  window. Enter jumps to the result wherever it lives.
- **Move between windows.** Drag a tab into another window's panel, or use
  **Move to** in its menu. The tab itself moves, with its page state.
- **Recently closed.** The clock button lists tabs closed in this space. A
  reopened tab returns to its space with its title and folder.
- **Undo.** Removing pins, deleting a space and deleting a pinned folder each
  offer an undo for a few seconds.
- **Survives restarts.** Loose tabs keep their space, title and folder across a
  browser restart, and when a closed window is reopened.
- **Media.** A player bar for whatever is playing, with volume and
  picture-in-picture, plus play and mute on each media tab's row.
- **Downloads.** Recent downloads fan out from the corner of the panel.
- **Sync.** Optionally mirror spaces, pins and pinned folders across machines
  through Chrome Sync. Open tabs stay local.

## Keyboard

Inside the panel:

| Keys | Action |
| --- | --- |
| `/` or `Cmd/Ctrl+F` | Search every space and window |
| `↑` `↓` | Move the highlight |
| `Enter` | Open the highlighted row |
| `Shift+↑` `Shift+↓` | Extend the selection |
| `Cmd/Ctrl+A` | Select all |
| `Delete` | Close the selected tabs |
| `F2` | Rename |
| `Cmd/Ctrl+Z` | Undo the last removal, or reopen the last closed tab |
| `Ctrl+1`–`9` | Switch space |
| `Esc` | Collapse the selection, then clear the search |

Global commands, bound at `chrome://extensions/shortcuts`:

| Command | Default |
| --- | --- |
| Search tabs in every space and window | `Cmd/Ctrl+Shift+K` |
| Copy current URL | `Cmd/Ctrl+Shift+C` |
| Switch to the next / previous space | unbound |
| Move the current tab to the next / previous space | unbound |
| Pin or unpin the current tab | unbound |
| Return the current pin to its home URL | unbound |
| Switch to space 1–9 | unbound |

## Develop

```sh
make install   # npm install
make check     # type-check and run the tests
npm run dev    # rebuild into dist/ on change
make build     # production build into dist/
```

Load `dist/` from `chrome://extensions` with Developer mode on (**Load
unpacked**), then click the toolbar icon to open the panel.

`make help` lists the remaining targets (icons, packaging, version bumps).

## How it is put together

| Path | Role |
| --- | --- |
| `src/background.ts` | Service worker. Owns all state changes and every `chrome.tabs` call. |
| `src/storage.ts` | The stored state and the pure functions that transform it. |
| `src/panelState.ts` | Builds what a panel shows from the stored state and the live tabs. |
| `src/tabSnapshot.ts` | Url-keyed record of loose tabs, used to restore them after a restart. |
| `src/sync.ts` | The subset mirrored to `chrome.storage.sync`. |
| `src/contentScript.ts`, `src/mediaBridge.ts` | In-page link routing and media reporting. |
| `src/sidepanel/` | The Svelte 5 panel. It sends messages (`src/messaging.ts`) and renders the reply. |

State is keyed by Chrome's tab ids, which change on restart. Home pins are
re-bound by URL through the pin itself; loose tabs are re-bound from the
snapshot. Both happen in a short window after startup so a tab you open later
is never claimed by mistake.
