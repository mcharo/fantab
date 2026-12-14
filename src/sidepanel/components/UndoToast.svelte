<script lang="ts">
  interface Props {
    message: string;
    onUndo: () => void;
    onDismiss: () => void;
  }

  let { message, onUndo, onDismiss }: Props = $props();
</script>

<div class="toast" role="status" aria-live="polite">
  <span class="message">{message}</span>
  <button class="undo" onclick={onUndo}>Undo</button>
  <button class="dismiss" onclick={onDismiss} title="Dismiss" aria-label="Dismiss">
    ×
  </button>
</div>

<style>
  /* Sits in the layout flow just above the space dock, so it never covers the
     rows it's talking about. */
  .toast {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-shrink: 0;
    margin: 0 8px 8px;
    padding: 6px 6px 6px 12px;
    border: 1px solid var(--border-color);
    border-radius: var(--radius-md);
    background: var(--bg-secondary);
    box-shadow: var(--shadow-sm);
    font-size: 13px;
  }

  .message {
    flex: 1 1 auto;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    color: var(--text-primary);
  }

  .undo {
    flex: 0 0 auto;
    padding: 4px 10px;
    border-radius: var(--radius-sm);
    color: var(--accent-color);
    font-size: 13px;
    font-weight: 600;
  }

  .undo:hover {
    background: var(--bg-hover);
  }

  .dismiss {
    flex: 0 0 auto;
    width: 24px;
    height: 24px;
    border-radius: var(--radius-sm);
    color: var(--text-secondary);
    font-size: 16px;
    line-height: 1;
  }

  .dismiss:hover {
    background: var(--bg-hover);
    color: var(--text-primary);
  }
</style>
