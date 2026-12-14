<script lang="ts">
  import { getFaviconUrl } from '../../lib/url';
  import type { SearchEntry } from '../../types';
  import Icon from './Icon.svelte';
  import SpaceGlyph from './SpaceGlyph.svelte';

  interface Props {
    entry: SearchEntry;
    selected: boolean;
    onActivate: (entry: SearchEntry) => void;
  }

  let { entry, selected, onActivate }: Props = $props();

  let faviconFailed = $state(false);

  const faviconUrl = $derived.by(() => {
    try {
      return entry.url ? getFaviconUrl(entry.url) : '';
    } catch {
      return '';
    }
  });

  $effect(() => {
    entry.url;
    faviconFailed = false;
  });

  // Where activating this row takes you, spelled out because it leaves the
  // current list: another space, another window, or both.
  const location = $derived(
    entry.otherWindow ? `${entry.spaceName} · other window` : entry.spaceName,
  );
</script>

<button
  class="result"
  class:selected
  class:closed={entry.tabId === null}
  onclick={() => onActivate(entry)}
  title={entry.url}
  data-nav-key={entry.key}
>
  <span class="favicon">
    {#if faviconUrl && !faviconFailed}
      <img
        src={faviconUrl}
        alt=""
        width="18"
        height="18"
        onerror={() => (faviconFailed = true)}
      />
    {:else if entry.homePinId}
      <Icon name="pin" size={15} />
    {:else}
      <span class="dot">•</span>
    {/if}
  </span>
  <span class="title">{entry.title}</span>
  <span class="location">
    <SpaceGlyph icon={entry.spaceIcon} size={13} />
    <span class="location-label">{location}</span>
  </span>
</button>

<style>
  .result {
    display: flex;
    align-items: center;
    gap: 8px;
    width: 100%;
    min-height: var(--tab-row-min-height);
    padding: var(--tab-row-pad-y) 8px;
    border-radius: var(--radius-md);
    color: var(--text-primary);
    text-align: left;
  }

  /* Same surfaces as a tab row, so the highlight reads as one list. */
  .result:hover,
  .result.selected {
    background: var(--bg-secondary);
  }

  .favicon {
    display: flex;
    align-items: center;
    justify-content: center;
    flex: 0 0 28px;
    height: 28px;
    color: var(--text-secondary);
  }

  .favicon img {
    border-radius: 4px;
  }

  .result.closed .favicon img {
    opacity: 0.55;
    filter: grayscale(0.6);
  }

  .dot {
    color: var(--text-tertiary);
  }

  .title {
    flex: 1 1 auto;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: var(--tab-title-font-size, 15px);
  }

  .result.closed .title {
    color: var(--text-secondary);
  }

  .location {
    display: flex;
    align-items: center;
    gap: 4px;
    flex: 0 1 auto;
    min-width: 0;
    max-width: 45%;
    color: var(--text-secondary);
    font-size: 12px;
  }

  .location-label {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
</style>
