<script lang="ts">
  import type { ActiveMedia } from '../../types';
  import Icon from './Icon.svelte';

  interface Props {
    sources: ActiveMedia[];
    /** The source the player bar controls right now. */
    activeTabId: number;
    /** Whether that source was picked here, rather than followed. */
    pinned: boolean;
    /** Mark the sources whose video the mirror can and can't show. */
    showMirrorSupport?: boolean;
    /** Pick a source to stay on, or null to go back to following playback. */
    onSelect: (tabId: number | null) => void;
    onClose: () => void;
  }

  let {
    sources,
    activeTabId,
    pinned,
    showMirrorSupport = false,
    onSelect,
    onClose,
  }: Props = $props();

  let menuEl: HTMLDivElement | undefined = $state();

  function items(): HTMLButtonElement[] {
    return [...(menuEl?.querySelectorAll<HTMLButtonElement>('button') ?? [])];
  }

  // Start on the source being controlled, so the arrow keys move from there.
  $effect(() => {
    if (!menuEl) return;
    const current = menuEl.querySelector<HTMLButtonElement>('.current');
    (current ?? items()[0])?.focus();
  });

  function select(tabId: number | null) {
    onClose();
    onSelect(tabId);
  }

  // Keys are handled here, and kept from the panel's own handler, which would
  // otherwise move the tab selection behind the menu (or open a tab on Enter).
  function handleKeydown(event: KeyboardEvent) {
    if (event.key === 'Enter' || event.key === ' ') {
      event.stopPropagation();
      return;
    }

    if (event.key === 'Escape' || event.key === 'Tab') {
      event.preventDefault();
      event.stopPropagation();
      onClose();
      return;
    }

    const step =
      event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0;
    if (step === 0) return;

    event.preventDefault();
    event.stopPropagation();
    const buttons = items();
    if (buttons.length === 0) return;
    const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const next = index === -1 ? 0 : index + step;
    buttons[(next + buttons.length) % buttons.length].focus();
  }

  function detail(source: ActiveMedia): string {
    const playback = source.isPlaying ? 'Playing' : 'Paused';
    return source.artist ? `${playback} · ${source.artist}` : playback;
  }
</script>

<div
  class="source-overlay"
  role="presentation"
  onpointerdown={onClose}
  oncontextmenu={(event) => {
    event.preventDefault();
    onClose();
  }}
></div>

<div
  bind:this={menuEl}
  class="source-menu"
  role="menu"
  tabindex="-1"
  aria-label="Media to control"
  onkeydown={handleKeydown}
>
  {#each sources as source (source.tabId)}
    {@const current = source.tabId === activeTabId}
    <button
      class="source"
      class:current
      role="menuitemradio"
      aria-checked={current && pinned}
      title={source.title}
      onclick={() => select(source.tabId)}
    >
      {#if source.faviconUrl}
        <img class="favicon" src={source.faviconUrl} alt="" />
      {:else}
        <span class="favicon favicon-fallback" aria-hidden="true"></span>
      {/if}
      <span class="labels">
        <span class="title">{source.title}</span>
        <span class="detail">{detail(source)}</span>
      </span>
      {#if showMirrorSupport && source.hasVideo}
        <span
          class="mark"
          class:unavailable={source.videoProtected}
          title={source.videoProtected
            ? 'Protected video: can’t be shown here'
            : 'Video can be shown here'}
        >
          <Icon name={source.videoProtected ? 'video-off' : 'video'} size={14} />
        </span>
      {/if}
      {#if current && pinned}
        <span class="mark pinned" title="Staying on this tab">
          <Icon name="pin" size={14} />
        </span>
      {/if}
    </button>
  {/each}

  <div class="separator" role="separator"></div>

  <button
    class="source"
    role="menuitemradio"
    aria-checked={!pinned}
    onclick={() => select(null)}
  >
    <span class="favicon check" aria-hidden="true">
      {#if !pinned}
        <Icon name="check" size={15} />
      {/if}
    </span>
    <span class="labels">
      <span class="title">Auto</span>
      <span class="detail">Follow whatever is playing</span>
    </span>
  </button>
</div>

<style>
  .source-overlay {
    position: fixed;
    inset: 0;
    z-index: 50;
  }

  .source-menu {
    position: absolute;
    left: 0;
    right: 0;
    bottom: calc(100% + 6px);
    z-index: 51;
    display: flex;
    flex-direction: column;
    gap: 1px;
    max-height: min(320px, 60vh);
    padding: 4px;
    overflow-y: auto;
    border: 1px solid var(--border-color);
    border-radius: var(--radius-md);
    background: var(--bg-primary);
    box-shadow: var(--shadow-md);
    outline: none;
  }

  .source {
    flex-shrink: 0;
    display: flex;
    align-items: center;
    gap: 8px;
    width: 100%;
    min-width: 0;
    padding: 6px 8px;
    border-radius: var(--radius-sm);
    color: var(--text-primary);
    text-align: left;
  }

  .source:hover,
  .source:focus-visible {
    background: var(--bg-hover);
    outline: none;
  }

  .source.current {
    background: var(--active-bg);
  }

  .source.current .title {
    color: var(--accent-color);
  }

  .favicon {
    width: 18px;
    height: 18px;
    flex-shrink: 0;
    border-radius: 4px;
    object-fit: cover;
  }

  .favicon-fallback {
    background: var(--bg-secondary);
  }

  .check {
    display: flex;
    align-items: center;
    justify-content: center;
    color: var(--accent-color);
  }

  .labels {
    flex: 1;
    display: flex;
    flex-direction: column;
    min-width: 0;
    line-height: 1.25;
  }

  .title,
  .detail {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .title {
    font-size: 12px;
    font-weight: 600;
  }

  .detail {
    font-size: 11px;
    color: var(--text-secondary);
  }

  .mark {
    display: flex;
    align-items: center;
    flex-shrink: 0;
    color: var(--text-secondary);
  }

  .mark.unavailable {
    color: var(--text-tertiary);
  }

  .mark.pinned {
    color: var(--accent-color);
  }

  .separator {
    flex-shrink: 0;
    height: 1px;
    margin: 4px 6px;
    background: var(--border-color);
  }
</style>
