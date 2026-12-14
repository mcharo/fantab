<script lang="ts">
  interface Props {
    searchQuery: string;
    searchOpen?: boolean;
    /**
     * Bumped by the parent to put the cursor in the search field (the `/` key,
     * the search shortcut), opening it first when needed.
     */
    focusSignal?: number;
    /** Whether the active space has recently closed tabs to offer. */
    hasRecentlyClosed?: boolean;
    onSearchChange: (query: string) => void;
    /** Move from the search field into the results (ArrowDown / Enter). */
    onSearchKey?: (key: 'ArrowDown' | 'ArrowUp' | 'Enter') => void;
    onOpenSettings: () => void;
    /** Open the recently-closed list, anchored below the button. */
    onOpenRecentlyClosed: (x: number, y: number) => void;
    onCollapse: () => void;
  }

  import { tick, untrack } from 'svelte';
  import Icon from './Icon.svelte';

  let {
    searchQuery,
    searchOpen = $bindable(false),
    focusSignal = 0,
    hasRecentlyClosed = false,
    onSearchChange,
    onSearchKey,
    onOpenSettings,
    onOpenRecentlyClosed,
    onCollapse,
  }: Props = $props();

  let searchInput: HTMLInputElement | undefined = $state(undefined);

  const showSearch = $derived(searchOpen || searchQuery.trim().length > 0);

  function toggleSearch() {
    if (showSearch) {
      searchOpen = false;
      onSearchChange('');
      return;
    }

    searchOpen = true;
    requestAnimationFrame(() => searchInput?.focus());
  }

  // Focus as soon as the field exists (not a frame later), so the keys typed
  // right after the shortcut land in it. An existing query is selected so the
  // next keystroke replaces it; a fresh field is left alone, or that selection
  // would swallow the first characters typed.
  $effect(() => {
    if (focusSignal === 0) return;
    const hadQuery = untrack(() => searchQuery.length > 0);
    searchOpen = true;
    void tick().then(() => {
      searchInput?.focus();
      if (hadQuery) searchInput?.select();
    });
  });

  function openRecentlyClosed(event: MouseEvent) {
    const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
    onOpenRecentlyClosed(rect.left, rect.bottom + 4);
  }
</script>

<header class="toolbar">
  <div class="bar">
    <div class="cluster">
      <button class="tool-btn" onclick={onCollapse} title="Collapse sidebar">
        <Icon name="sidebar" size={17} />
      </button>
      <button class="tool-btn" onclick={onOpenSettings} title="Settings">
        <Icon name="settings" size={17} />
      </button>
      <button
        class="tool-btn"
        class:active={showSearch}
        onclick={toggleSearch}
        title={showSearch ? 'Close search' : 'Search tabs (/)'}
      >
        {#if showSearch}
          <Icon name="x" size={17} />
        {:else}
          <Icon name="search" size={17} />
        {/if}
      </button>
      <button
        class="tool-btn"
        onclick={openRecentlyClosed}
        disabled={!hasRecentlyClosed}
        title={hasRecentlyClosed
          ? 'Recently closed tabs'
          : 'No recently closed tabs in this space'}
        aria-label="Recently closed tabs"
      >
        <Icon name="history" size={17} />
      </button>
    </div>
  </div>

  {#if showSearch}
    <input
      bind:this={searchInput}
      class="search"
      type="search"
      value={searchQuery}
      placeholder="Search tabs"
      oninput={(event) =>
        onSearchChange((event.target as HTMLInputElement).value)}
      onkeydown={(event) => {
        if (event.key === 'Escape') {
          event.stopPropagation();
          searchOpen = false;
          onSearchChange('');
        } else if (
          event.key === 'ArrowDown' ||
          event.key === 'ArrowUp' ||
          event.key === 'Enter'
        ) {
          // Results are driven from the field: arrows move the highlight,
          // Enter opens it, and typing keeps going without a click.
          event.preventDefault();
          event.stopPropagation();
          onSearchKey?.(event.key);
        }
      }}
    />
  {/if}
</header>

<style>
  .toolbar {
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding: 6px 8px;
    flex-shrink: 0;
  }

  .bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
  }

  .cluster {
    display: flex;
    align-items: center;
    gap: 2px;
  }

  /* Icon-only: no chrome at rest, the rounded button shape fades in on hover. */
  .tool-btn {
    display: flex;
    align-items: center;
    justify-content: center;
    height: 28px;
    width: 28px;
    border-radius: var(--radius-sm);
    background: transparent;
    color: var(--text-primary);
    transition: background 0.12s ease;
  }

  .tool-btn:hover:not(:disabled),
  .tool-btn.active {
    background: var(--bg-hover);
  }

  .tool-btn:disabled {
    cursor: default;
    opacity: 0.35;
  }

  .search {
    width: 100%;
    height: 30px;
    border: 1px solid var(--border-color);
    border-radius: var(--radius-sm);
    background: var(--bg-secondary);
    color: var(--text-primary);
    outline: none;
    padding: 0 9px;
  }

  .search:focus {
    border-color: var(--accent-color);
  }
</style>
