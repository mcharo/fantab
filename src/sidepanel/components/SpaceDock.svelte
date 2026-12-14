<script lang="ts">
  import {
    SPACE_EMOJIS,
    SPACE_ICONS,
    iconForSpaceIndex,
    isSpaceIconId,
  } from '../../spaceIcons';
  import { get } from 'svelte/store';
  import type { SpaceIcon, SpaceSummary } from '../../types';
  import { confirmDialog, promptDialog } from '../dialog';
  import { dragState, type DragState } from '../dragState';
  import Icon from './Icon.svelte';
  import SpaceGlyph from './SpaceGlyph.svelte';

  interface Props {
    spaces: SpaceSummary[];
    activeSpaceId: string;
    onSwitchSpace: (spaceId: string) => void;
    onCreateSpace: (name: string, icon: SpaceIcon) => void;
    onUpdateSpace: (
      spaceId: string,
      updates: { name?: string; icon?: SpaceIcon },
    ) => void;
    onDeleteSpace: (spaceId: string) => void;
    onReorderSpace: (
      spaceId: string,
      targetSpaceId: string,
      position: 'before' | 'after',
    ) => void;
    /** A tab, selection or folder dragged from the list was dropped on a space. */
    onDropOnSpace: (spaceId: string, drag: DragState) => void;
  }

  let {
    spaces,
    activeSpaceId,
    onSwitchSpace,
    onCreateSpace,
    onUpdateSpace,
    onDeleteSpace,
    onReorderSpace,
    onDropOnSpace,
  }: Props = $props();

  // Two kinds of drag land on a space button: another space (reorder, shown as
  // an insertion line beside the button) and rows from the tab list (move into
  // the space, shown by highlighting the button). Space drags are tracked here
  // rather than read from DataTransfer, which is unreadable during dragover.
  const SPACE_DRAG_MIME = 'application/x-fantab-space';
  type SpaceDropMode = 'before' | 'after' | 'into';

  let draggedSpaceId = $state<string | null>(null);
  let dropTarget = $state<{ id: string; mode: SpaceDropMode } | null>(null);

  function spaceDropMode(
    event: DragEvent,
    space: SpaceSummary,
  ): SpaceDropMode | null {
    if (draggedSpaceId !== null) {
      if (draggedSpaceId === space.id) return null;
      const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
      return event.clientX < rect.left + rect.width / 2 ? 'before' : 'after';
    }

    // Rows already live in the active space; only other spaces are targets.
    return get(dragState) && space.id !== activeSpaceId ? 'into' : null;
  }

  function handleSpaceDragStart(event: DragEvent, space: SpaceSummary) {
    draggedSpaceId = space.id;
    if (event.dataTransfer) {
      event.dataTransfer.setData(SPACE_DRAG_MIME, space.id);
      event.dataTransfer.effectAllowed = 'move';
    }
  }

  function handleSpaceDragEnd() {
    draggedSpaceId = null;
    dropTarget = null;
  }

  function handleSpaceDragOver(event: DragEvent, space: SpaceSummary) {
    const mode = spaceDropMode(event, space);
    if (!mode) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
    dropTarget = { id: space.id, mode };
  }

  function handleSpaceDragLeave(space: SpaceSummary) {
    if (dropTarget?.id === space.id) dropTarget = null;
  }

  function handleSpaceDrop(event: DragEvent, space: SpaceSummary) {
    const mode = spaceDropMode(event, space);
    dropTarget = null;
    if (!mode) return;
    event.preventDefault();
    event.stopPropagation();

    if (mode === 'into') {
      const drag = get(dragState);
      dragState.set(null);
      if (drag) onDropOnSpace(space.id, drag);
      return;
    }

    const moving = draggedSpaceId;
    draggedSpaceId = null;
    if (moving) onReorderSpace(moving, space.id, mode);
  }

  let editingSpaceId = $state<string | null>(null);
  let draftName = $state('');
  let draftIcon = $state<SpaceIcon>('circle');
  let iconTab = $state<'icons' | 'emoji'>('icons');

  const editingSpace = $derived(
    spaces.find((space) => space.id === editingSpaceId),
  );

  function openEditor(space: SpaceSummary, event?: Event) {
    event?.preventDefault();
    event?.stopPropagation();

    editingSpaceId = space.id;
    draftName = space.name;
    draftIcon = space.icon;
    iconTab = isSpaceIconId(space.icon) ? 'icons' : 'emoji';
  }

  function closeEditor() {
    editingSpaceId = null;
  }

  function saveEditor() {
    if (!editingSpaceId) return;

    onUpdateSpace(editingSpaceId, {
      name: draftName,
      icon: draftIcon,
    });
    closeEditor();
  }

  async function createSpace() {
    const result = await promptDialog({
      title: 'New space',
      label: 'Space name',
      value: `Space ${spaces.length + 1}`,
      confirmLabel: 'Create',
    });
    if (result === null) return;

    const name = result.trim();
    if (!name) return;

    onCreateSpace(name, iconForSpaceIndex(spaces.length));
  }

  async function deleteSpace() {
    if (!editingSpace || spaces.length <= 1) return;

    const confirmed = await confirmDialog({
      title: 'Delete space',
      message: `Delete "${editingSpace.name}"? Its pins are removed, and its open tabs move to another space.`,
      confirmLabel: 'Delete',
      danger: true,
    });
    if (!confirmed) return;

    onDeleteSpace(editingSpace.id);
    closeEditor();
  }
</script>

<footer class="space-dock-shell" aria-label="Spaces">
  {#if editingSpace}
    <div class="space-popover">
      <div class="editor-row">
        <input
          class="space-name-input"
          value={draftName}
          placeholder="Space name"
          oninput={(event) =>
            (draftName = (event.target as HTMLInputElement).value)}
          onkeydown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault();
              saveEditor();
            }
            if (event.key === 'Escape') {
              event.preventDefault();
              closeEditor();
            }
          }}
        />
        <button class="editor-btn primary" onclick={saveEditor}>Save</button>
      </div>

      <div class="icon-tabs" role="tablist" aria-label="Icon style">
        <button
          class="icon-tab"
          class:active={iconTab === 'icons'}
          role="tab"
          aria-selected={iconTab === 'icons'}
          onclick={() => (iconTab = 'icons')}
        >
          Icons
        </button>
        <button
          class="icon-tab"
          class:active={iconTab === 'emoji'}
          role="tab"
          aria-selected={iconTab === 'emoji'}
          onclick={() => (iconTab = 'emoji')}
        >
          Emoji
        </button>
      </div>

      {#if iconTab === 'icons'}
        <div class="icon-grid" aria-label="Space icons">
          {#each SPACE_ICONS as icon (icon.id)}
            <button
              class="icon-choice"
              class:selected={draftIcon === icon.id}
              onclick={() => (draftIcon = icon.id)}
              title={icon.label}
              aria-label={icon.label}
            >
              <Icon name={icon.id} size={18} />
            </button>
          {/each}
        </div>
      {:else}
        <div class="icon-grid emoji-grid" aria-label="Space emoji">
          {#each SPACE_EMOJIS as emoji (emoji)}
            <button
              class="icon-choice emoji-choice"
              class:selected={draftIcon === emoji}
              onclick={() => (draftIcon = emoji)}
              aria-label={`Emoji ${emoji}`}
            >
              {emoji}
            </button>
          {/each}
        </div>
      {/if}

      <div class="editor-actions">
        <button class="editor-btn" onclick={closeEditor}>Cancel</button>
        <button
          class="editor-btn danger"
          onclick={deleteSpace}
          disabled={spaces.length <= 1}
        >
          Delete
        </button>
      </div>
    </div>
  {/if}

  <div class="space-dock">
    <span class="dock-edge" aria-hidden="true"></span>

    <div class="spaces">
      {#each spaces as space (space.id)}
        <button
          class="space-btn"
          class:active={space.id === activeSpaceId}
          class:dragging={draggedSpaceId === space.id}
          class:dropBefore={dropTarget?.id === space.id &&
            dropTarget.mode === 'before'}
          class:dropAfter={dropTarget?.id === space.id &&
            dropTarget.mode === 'after'}
          class:dropInto={dropTarget?.id === space.id &&
            dropTarget.mode === 'into'}
          draggable="true"
          ondragstart={(event) => handleSpaceDragStart(event, space)}
          ondragend={handleSpaceDragEnd}
          ondragover={(event) => handleSpaceDragOver(event, space)}
          ondragleave={() => handleSpaceDragLeave(space)}
          ondrop={(event) => handleSpaceDrop(event, space)}
          onclick={() => onSwitchSpace(space.id)}
          ondblclick={(event) => openEditor(space, event)}
          oncontextmenu={(event) => openEditor(space, event)}
          title={`${space.name} - double-click or right-click to edit, drag to reorder`}
          aria-label={space.name}
        >
          <SpaceGlyph icon={space.icon} size={18} />
        </button>
      {/each}
    </div>

    <button class="add-space-btn" onclick={createSpace} title="New space">
      <Icon name="plus" size={18} />
    </button>
  </div>
</footer>

<style>
  .space-dock-shell {
    position: relative;
    flex-shrink: 0;
    padding: 8px 10px 10px;
    border-top: 1px solid var(--border-color);
    background: color-mix(in srgb, var(--bg-primary) 92%, transparent);
  }

  .space-dock {
    display: flex;
    align-items: center;
    gap: 8px;
    min-height: 42px;
  }

  /* The spaces stay centred in the dock; the invisible edge spacer mirrors the
     always-visible add button on the right so it doesn't pull them off-centre. */
  .spaces {
    flex: 1;
    min-width: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 8px;
  }

  .dock-edge {
    flex: 0 0 34px;
  }

  .space-btn,
  .add-space-btn,
  .icon-choice {
    display: flex;
    align-items: center;
    justify-content: center;
    border-radius: 999px;
  }

  .space-btn {
    width: 34px;
    height: 34px;
    /* Bare icon by default; the circle background only reveals on hover. */
    background: transparent;
    color: var(--text-secondary);
    transition:
      background 0.13s,
      color 0.13s,
      transform 0.15s;
  }

  .space-btn:hover {
    background: var(--bg-hover);
    color: var(--text-primary);
    transform: translateY(-1px);
  }

  .space-btn.active {
    background: var(--active-bg);
    color: var(--accent-color);
  }

  .space-btn {
    position: relative;
  }

  .space-btn.dragging {
    opacity: 0.4;
  }

  /* Reorder: an insertion line in the gap beside the button. */
  .space-btn.dropBefore::before,
  .space-btn.dropAfter::after {
    content: '';
    position: absolute;
    top: 5px;
    bottom: 5px;
    width: 2px;
    border-radius: 1px;
    background: var(--accent-color);
  }

  .space-btn.dropBefore::before {
    left: -5px;
  }

  .space-btn.dropAfter::after {
    right: -5px;
  }

  /* Rows dragged from the list: the space itself is the target. */
  .space-btn.dropInto {
    background: var(--active-bg);
    color: var(--accent-color);
    outline: 2px solid var(--accent-color);
    outline-offset: 1px;
  }

  .add-space-btn {
    flex: 0 0 34px;
    width: 34px;
    height: 34px;
    /* Bare icon by default; the circle background only reveals on hover. */
    background: transparent;
    color: var(--text-secondary);
    transition:
      background 0.13s,
      color 0.13s;
  }

  .add-space-btn:hover {
    background: var(--bg-hover);
    color: var(--text-primary);
  }

  .space-popover {
    position: absolute;
    left: 10px;
    right: 10px;
    bottom: calc(100% + 6px);
    z-index: 4;
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding: 10px;
    border: 1px solid var(--border-color);
    border-radius: var(--radius-md);
    background: var(--bg-primary);
    box-shadow: var(--shadow-md);
  }

  .editor-row,
  .editor-actions {
    display: flex;
    align-items: center;
    gap: 8px;
  }

  .space-name-input {
    min-width: 0;
    flex: 1;
    height: 30px;
    border: 1px solid var(--border-color);
    border-radius: var(--radius-sm);
    background: var(--bg-secondary);
    outline: none;
    padding: 0 8px;
  }

  .space-name-input:focus {
    border-color: var(--accent-color);
  }

  .editor-btn {
    height: 30px;
    padding: 0 10px;
    border-radius: var(--radius-sm);
    background: var(--bg-secondary);
    color: var(--text-primary);
    font-weight: 650;
  }

  .editor-btn:hover:not(:disabled) {
    background: var(--bg-hover);
  }

  .editor-btn.primary {
    background: var(--active-bg);
    color: var(--accent-color);
  }

  .editor-btn.danger {
    margin-left: auto;
    color: var(--danger-text);
  }

  .editor-btn:disabled {
    cursor: default;
    opacity: 0.35;
  }

  .icon-tabs {
    display: flex;
    gap: 2px;
    padding: 2px;
    border: 1px solid var(--border-color);
    border-radius: var(--radius-sm);
    background: var(--bg-secondary);
  }

  .icon-tab {
    flex: 1;
    height: 26px;
    border-radius: calc(var(--radius-sm) - 1px);
    color: var(--text-secondary);
    font-size: 12px;
    font-weight: 650;
  }

  .icon-tab:hover:not(.active) {
    background: var(--bg-hover);
    color: var(--text-primary);
  }

  .icon-tab.active {
    background: var(--active-bg);
    color: var(--accent-color);
  }

  .icon-grid {
    display: grid;
    grid-template-columns: repeat(6, minmax(0, 1fr));
    gap: 6px;
    max-height: 168px;
    overflow-y: auto;
  }

  .icon-choice {
    aspect-ratio: 1;
    min-width: 0;
    background: var(--bg-secondary);
    color: var(--text-secondary);
  }

  .icon-choice:hover,
  .icon-choice.selected {
    background: var(--active-bg);
    color: var(--accent-color);
  }

  .emoji-choice {
    font-size: 18px;
    line-height: 1;
  }
</style>
