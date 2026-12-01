<script lang="ts">
  import { onDestroy } from 'svelte';
  import { prefersReducedMotion } from 'svelte/motion';
  import { Button, Icon } from '@supadashboard/kit';

  let {
    title,
    anchor,
    displays,
    onchoose,
    onclose,
  }: {
    title: string;
    anchor: DOMRect;
    displays: { id: string; label: string }[];
    onchoose: (display: string) => void;
    onclose: () => void;
  } = $props();
  let dialog = $state<HTMLDialogElement>();
  let panel = $state<HTMLElement>();
  const margin = 8;
  // The finger that opened the menu lifts over the backdrop; only a tap that also began there dismisses it.
  let outside = false;
  let opened = false;
  let closing = $state(false);
  let placedBelow = true;
  let animation: Animation | undefined;

  // Modal, so a tap outside only closes it and Escape and focus work natively; top layer, so the tile's clip
  // cannot cut it. Placed below the icon, or above it when the screen ends first, and expands from the anchor.
  $effect(() => {
    if (!dialog || !panel || displays.length === 0 || closing) {
      return;
    }
    if (!dialog.open) {
      dialog.showModal();
    }
    const width = panel.offsetWidth;
    const height = panel.offsetHeight;
    const below = anchor.bottom + margin;
    placedBelow = below + height <= innerHeight - margin;
    const top = placedBelow ? below : Math.max(margin, anchor.top - margin - height);
    const left = Math.max(margin, Math.min(anchor.left, innerWidth - width - margin));
    const originX = Math.max(12, Math.min(anchor.left + anchor.width / 2 - left, width - 12));
    panel.style.top = `${top}px`;
    panel.style.left = `${left}px`;
    panel.style.transformOrigin = `${originX}px ${placedBelow ? 0 : height}px`;

    if (!opened) {
      opened = true;
      if (!prefersReducedMotion.current) {
        const shift = placedBelow ? -6 : 6;
        animation?.cancel();
        animation = panel.animate(
          [
            { opacity: 0, transform: `translate3d(0, ${shift}px, 0) scale(0.92)` },
            { opacity: 1, transform: 'translate3d(0, 0, 0) scale(1)' },
          ],
          { duration: 170, easing: 'cubic-bezier(0.16, 1, 0.3, 1)' },
        );
      }
    }
  });

  function closeMenu() {
    if (closing) {
      return;
    }
    closing = true;
    animation?.cancel();
    if (prefersReducedMotion.current || !panel) {
      dialog?.close();
      return;
    }
    const shift = placedBelow ? -4 : 4;
    const outro = panel.animate(
      [
        { opacity: 1, transform: 'translate3d(0, 0, 0) scale(1)' },
        { opacity: 0, transform: `translate3d(0, ${shift}px, 0) scale(0.95)` },
      ],
      { duration: 110, easing: 'cubic-bezier(0.4, 0, 1, 1)', fill: 'forwards' },
    );
    animation = outro;
    const finish = () => {
      if (dialog?.open) {
        dialog.close();
      }
    };
    void outro.finished.then(finish, finish);
  }

  function choose(display: string) {
    if (closing) {
      return;
    }
    onchoose(display);
    closeMenu();
  }

  onDestroy(() => {
    animation?.cancel();
  });
</script>

<dialog
  bind:this={dialog}
  class="display-menu"
  aria-label={`Move ${title || 'tab'} to display`}
  {onclose}
  oncancel={(event) => {
    event.preventDefault();
    closeMenu();
  }}
  onpointerdown={(event) => {
    event.stopPropagation();
    outside = event.target === dialog;
  }}
  onclick={(event) => {
    if (outside && event.target === dialog) {
      closeMenu();
    }
  }}
>
  <div
    bind:this={panel}
    class="panel"
    class:pointer-events-none={closing}
  >
    {#each displays as display (display.id)}
      <Button
        variant="ghost"
        class="h-12 w-full justify-start gap-3 rounded-[10px] px-3 text-[15px]"
        onclick={() => choose(display.id)}
      >
        <Icon
          name="Monitor"
          size={18}
        />
        <span class="truncate">{display.label}</span>
      </Button>
    {/each}
  </div>
</dialog>

<style>
  .display-menu {
    position: fixed;
    inset: 0;
    width: 100%;
    max-width: none;
    height: 100%;
    max-height: none;
    margin: 0;
    padding: 0;
    border: 0;
    background: transparent;
    outline: none;
  }
  .display-menu::backdrop {
    background: transparent;
  }
  .panel {
    position: absolute;
    display: grid;
    gap: 2px;
    min-width: 220px;
    max-width: min(320px, calc(100vw - 16px));
    padding: 6px;
    border: 1px solid var(--border);
    border-radius: 16px;
    background: var(--popover);
    color: var(--popover-foreground);
    box-shadow:
      0 2px 4px rgb(0 0 0 / 0.3),
      0 12px 32px rgb(0 0 0 / 0.45);
    will-change: transform, opacity;
  }
</style>
