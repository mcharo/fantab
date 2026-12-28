<script lang="ts" module>
  import type { SpaceIcon } from '../../types';
  import type { IconName } from './Icon.svelte';

  export type ContextMenuItem =
    | {
        type: 'action';
        label: string;
        onSelect: () => void;
        /** Optional leading space icon/emoji, rendered via SpaceGlyph. */
        icon?: SpaceIcon;
        /** Optional leading control icon (e.g. a folder), rendered via Icon. */
        glyph?: IconName;
        /** Optional leading site favicon (e.g. for a closed tab). */
        faviconUrl?: string;
        /** Optional trailing secondary text (e.g. an age, or a shortcut). */
        hint?: string;
        danger?: boolean;
        disabled?: boolean;
      }
    | {
        type: 'submenu';
        label: string;
        items: ContextMenuItem[];
        disabled?: boolean;
      }
    | { type: 'separator' };
</script>

<script lang="ts">
  import { isAimingAt, startAim, type SubmenuAim } from '../submenuAim';
  import Icon from './Icon.svelte';
  import SpaceGlyph from './SpaceGlyph.svelte';

  interface Props {
    x: number;
    y: number;
    items: ContextMenuItem[];
    onClose: () => void;
  }

  let { x, y, items, onClose }: Props = $props();

  let menuEl: HTMLDivElement | undefined = $state();
  let position = $state({ left: x, top: y });

  let openSubmenu = $state<number | null>(null);
  let submenuEl: HTMLDivElement | undefined = $state();
  let submenuStyle = $state('');

  // Keep the menu inside the viewport once its size is known.
  $effect(() => {
    if (!menuEl) return;

    const margin = 6;
    const rect = menuEl.getBoundingClientRect();
    const maxLeft = window.innerWidth - rect.width - margin;
    const maxTop = window.innerHeight - rect.height - margin;

    position = {
      left: Math.max(margin, Math.min(x, maxLeft)),
      top: Math.max(margin, Math.min(y, maxTop)),
    };
  });

  // Flip the submenu flyout to the other side (and nudge it up) when it would
  // overflow the viewport — the side panel is narrow so the right edge is tight.
  $effect(() => {
    if (openSubmenu === null || !submenuEl) {
      submenuStyle = '';
      return;
    }

    const wrap = submenuEl.parentElement;
    if (!wrap) return;

    const margin = 6;
    const wrapRect = wrap.getBoundingClientRect();
    const subRect = submenuEl.getBoundingClientRect();

    const flipX =
      wrapRect.right + subRect.width + margin > window.innerWidth &&
      wrapRect.left - subRect.width - margin >= 0;

    let offsetY = 0;
    if (wrapRect.top + subRect.height + margin > window.innerHeight) {
      offsetY = Math.min(
        0,
        window.innerHeight - margin - (wrapRect.top + subRect.height),
      );
    }

    const horizontal = flipX
      ? 'right: 100%; left: auto;'
      : 'left: 100%; right: auto;';
    submenuStyle = `${horizontal} top: ${offsetY}px;`;
  });

  // Diagonal-aim grace (see submenuAim.ts): rows crossed on the way from an
  // open submenu's trigger to its flyout must not close the submenu.
  const AIM_IDLE_MS = 250;
  let aim: SubmenuAim | null = null;
  let aimTimer: ReturnType<typeof setTimeout> | undefined;

  function clearAim() {
    aim = null;
    clearTimeout(aimTimer);
  }

  $effect(() => clearAim);

  /** The pointer is over a top-level row that wants `target` (a submenu index,
      or null for a plain row) to be the open submenu. */
  function hoverRow(target: number | null, event: PointerEvent) {
    clearTimeout(aimTimer);

    if (
      target !== openSubmenu &&
      aim &&
      submenuEl &&
      isAimingAt(
        aim,
        submenuEl.getBoundingClientRect(),
        event.clientX,
        event.clientY,
      )
    ) {
      // Passing through on the way to the flyout. Only hand over to this row
      // if the pointer comes to rest on it.
      aimTimer = setTimeout(() => {
        aim = null;
        openSubmenu = target;
      }, AIM_IDLE_MS);
      return;
    }

    openSubmenu = target;
    aim = target === null ? null : startAim(event.clientX, event.clientY);
  }

  function handleSelect(item: ContextMenuItem) {
    if (item.type !== 'action' || item.disabled) return;
    onClose();
    item.onSelect();
  }
</script>

<svelte:window
  onkeydown={(event) => {
    if (event.key === 'Escape') {
      event.stopPropagation();
      onClose();
    }
  }}
/>

{#snippet itemBody(item: Extract<ContextMenuItem, { type: 'action' }>)}
  {#if item.icon !== undefined}
    <span class="item-icon"><SpaceGlyph icon={item.icon} size={16} /></span>
  {:else if item.glyph !== undefined}
    <span class="item-icon"><Icon name={item.glyph} size={16} /></span>
  {:else if item.faviconUrl !== undefined}
    <span class="item-icon">
      {#if item.faviconUrl}
        <img class="item-favicon" src={item.faviconUrl} alt="" width="16" height="16" />
      {/if}
    </span>
  {/if}
  <span class="item-label">{item.label}</span>
  {#if item.hint}
    <span class="item-hint">{item.hint}</span>
  {/if}
{/snippet}

<div
  class="context-overlay"
  role="presentation"
  onpointerdown={onClose}
  oncontextmenu={(event) => {
    event.preventDefault();
    onClose();
  }}
>
  <div
    bind:this={menuEl}
    class="context-menu"
    role="menu"
    style="left: {position.left}px; top: {position.top}px"
    onpointerdown={(event) => event.stopPropagation()}
  >
    {#each items as item, index (index)}
      {#if item.type === 'separator'}
        <div class="context-separator" role="separator"></div>
      {:else if item.type === 'submenu'}
        <div class="submenu-wrap">
          <button
            class="context-item submenu-trigger"
            class:open={openSubmenu === index}
            role="menuitem"
            aria-haspopup="menu"
            aria-expanded={openSubmenu === index}
            disabled={item.disabled}
            onpointerenter={(event) => {
              if (!item.disabled) hoverRow(index, event);
            }}
            onpointermove={(event) => {
              // The last spot on the open trigger is where a move toward the
              // flyout starts from.
              if (openSubmenu === index) {
                aim = startAim(event.clientX, event.clientY);
              }
            }}
            onclick={(event) => {
              event.stopPropagation();
              if (item.disabled) return;
              clearAim();
              openSubmenu = openSubmenu === index ? null : index;
            }}
          >
            <span class="submenu-label">{item.label}</span>
            <span class="submenu-chevron">
              <Icon name="chevron-right" size={13} />
            </span>
          </button>
          {#if openSubmenu === index}
            <div
              bind:this={submenuEl}
              class="context-menu submenu-flyout"
              role="menu"
              style={submenuStyle}
              onpointerenter={clearAim}
            >
              {#each item.items as sub, subIndex (subIndex)}
                {#if sub.type === 'separator'}
                  <div class="context-separator" role="separator"></div>
                {:else if sub.type === 'action'}
                  <button
                    class="context-item"
                    class:danger={sub.danger}
                    role="menuitem"
                    disabled={sub.disabled}
                    onclick={() => handleSelect(sub)}
                  >
                    {@render itemBody(sub)}
                  </button>
                {/if}
              {/each}
            </div>
          {/if}
        </div>
      {:else}
        <button
          class="context-item"
          class:danger={item.danger}
          role="menuitem"
          disabled={item.disabled}
          onpointermove={(event) => hoverRow(null, event)}
          onclick={() => handleSelect(item)}
        >
          {@render itemBody(item)}
        </button>
      {/if}
    {/each}
  </div>
</div>

<style>
  .context-overlay {
    position: fixed;
    inset: 0;
    z-index: 50;
  }

  .context-menu {
    position: fixed;
    display: flex;
    flex-direction: column;
    gap: 1px;
    min-width: 150px;
    /* The side panel is narrow: long labels truncate rather than push the menu
       past the viewport edge. */
    max-width: min(300px, calc(100vw - 12px));
    padding: 4px;
    border: 1px solid var(--border-color);
    border-radius: var(--radius-md);
    background: var(--bg-primary);
    box-shadow: var(--shadow-md);
  }

  .context-item {
    display: flex;
    align-items: center;
    gap: 8px;
    width: 100%;
    padding: 7px 10px;
    border-radius: var(--radius-sm);
    color: var(--text-primary);
    font-size: 13px;
    text-align: left;
  }

  .item-icon {
    display: flex;
    align-items: center;
    justify-content: center;
    flex: 0 0 auto;
    min-width: 16px;
    color: var(--text-secondary);
  }

  .item-favicon {
    border-radius: 3px;
  }

  .item-label {
    flex: 1 1 auto;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .item-hint {
    flex: 0 0 auto;
    color: var(--text-tertiary);
    font-size: 12px;
    font-variant-numeric: tabular-nums;
  }

  .context-item:hover:not(:disabled) {
    background: var(--bg-hover);
  }

  .context-item.danger {
    color: var(--danger-text);
  }

  .context-item:disabled {
    cursor: default;
    opacity: 0.4;
  }

  .context-separator {
    height: 1px;
    margin: 4px 6px;
    background: var(--border-color);
  }

  .submenu-wrap {
    position: relative;
    display: flex;
  }

  .submenu-trigger {
    justify-content: space-between;
    gap: 8px;
  }

  .submenu-trigger.open:not(:disabled) {
    background: var(--bg-hover);
  }

  .submenu-label {
    flex: 1 1 auto;
  }

  .submenu-chevron {
    display: flex;
    align-items: center;
    color: var(--text-secondary);
  }

  /* Defined after .context-menu so the flyout escapes the fixed positioning of
     the base menu and anchors to its trigger row instead. */
  .submenu-flyout {
    position: absolute;
    top: 0;
    left: 100%;
    min-width: 132px;
  }
</style>
