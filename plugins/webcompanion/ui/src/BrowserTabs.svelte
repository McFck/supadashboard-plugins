<script lang="ts">
  import { onDestroy, onMount } from 'svelte';
  import { prefersReducedMotion } from 'svelte/motion';
  import { SvelteSet } from 'svelte/reactivity';
  import { Icon, type ControlConfig, type PluginBrowserAction } from '@supadashboard/kit';
  import DisplayMenu from './DisplayMenu.svelte';
  import { displayTargets } from './display-targets';
  import {
    tabOrientation,
    tabWindows,
    verticalColumns,
    verticalRowCount,
    type BrowserTab,
  } from './tabs';
  import { TabGestures } from './tab-gestures.svelte';
  import { displayNames, webCompanion } from './webcompanion.svelte';

  const PENDING_TIMEOUT_MS = 1500;
  const colors = {
    grey: '#a2a9b5',
    blue: '#78a8f8',
    red: '#f37f87',
    yellow: '#efc563',
    green: '#75c99e',
    pink: '#e290bf',
    purple: '#b4a2fb',
    cyan: '#71cad8',
    orange: '#f4a26d',
  };
  const browser = $derived(
    webCompanion.snapshot.kind === 'connected' ? webCompanion.snapshot : null,
  );
  const windows = $derived(tabWindows(browser));
  let { control }: { control?: ControlConfig } = $props();
  const horizontal = $derived(tabOrientation(control?.options) === 'horizontal');
  let viewport = $state<HTMLElement>();
  let track = $state<HTMLElement>();
  let viewportWidth = $state(0);
  let viewportHeight = $state(0);
  let gestures = $state<TabGestures>();
  const columns = $derived(
    horizontal ? 1 : verticalColumns(viewportWidth, viewportHeight, verticalRowCount(windows)),
  );
  let pending = $state<number | null>(null);
  let pendingTimer: ReturnType<typeof setTimeout> | undefined;
  let lastPress: { tab: number; x: number; y: number } | null = null;
  const brokenFavicons = new SvelteSet<string>();
  const active = $derived(pending ?? browser?.activeTab);
  const multiDisplay = $derived((browser?.displays.length ?? 0) > 1);
  let menu = $state.raw<{
    tab: BrowserTab;
    anchor: DOMRect;
    displays: ReturnType<typeof displayTargets>;
  } | null>(null);
  onMount(() => webCompanion.mount());
  onDestroy(() => clearTimeout(pendingTimer));
  $effect(() => {
    if (viewport && track) {
      const actions = new TabGestures(viewport, track, horizontal, send, openMenu);
      gestures = actions;
      return () => actions.destroy();
    }
  });
  // Hold optimistic active tab until Chrome's snapshot catches up (prevents A -> B -> A -> B flicker).
  $effect(() => {
    if (pending === null) {
      return;
    }
    const target = pending;
    if (
      !browser ||
      browser.activeTab === target ||
      !browser.tabs.some((entry) => entry.id === target)
    ) {
      clearTimeout(pendingTimer);
      pendingTimer = undefined;
      pending = null;
    }
  });

  function spawnRipple(tabNode: Element | null, tabId: number) {
    if (prefersReducedMotion.current || !(tabNode instanceof HTMLElement)) {
      return;
    }
    const layer = tabNode.querySelector<HTMLElement>('.ripple-layer');
    if (!layer) {
      return;
    }
    const rect = tabNode.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) {
      return;
    }
    const x = lastPress?.tab === tabId ? lastPress.x - rect.left : rect.width / 2;
    const y = lastPress?.tab === tabId ? lastPress.y - rect.top : rect.height / 2;
    const diameter = Math.max(
      1,
      2 *
        Math.max(
          Math.hypot(x, y),
          Math.hypot(rect.width - x, y),
          Math.hypot(x, rect.height - y),
          Math.hypot(rect.width - x, rect.height - y),
        ),
    );
    const wave = document.createElement('span');
    wave.className = 'ripple-wave';
    wave.style.left = `${x}px`;
    wave.style.top = `${y}px`;
    wave.style.width = `${diameter}px`;
    wave.style.height = `${diameter}px`;
    layer.append(wave);
    const animation = wave.animate(
      [
        { transform: 'translate(-50%, -50%) scale(0)', opacity: 0.12 },
        { transform: 'translate(-50%, -50%) scale(1)', opacity: 0 },
      ],
      { duration: 320, easing: 'ease-out', fill: 'forwards' },
    );
    const cleanup = () => wave.remove();
    void animation.finished.then(cleanup, cleanup);
  }

  async function select(tab: number, trigger: HTMLElement | null) {
    spawnRipple(trigger?.closest('.tab') ?? null, tab);
    lastPress = null;
    clearTimeout(pendingTimer);
    pending = tab;
    pendingTimer = setTimeout(() => {
      if (pending === tab) {
        pending = null;
      }
      pendingTimer = undefined;
    }, PENDING_TIMEOUT_MS);
    const ok = await webCompanion.action({ kind: 'select_tab', tab });
    if (!ok && pending === tab) {
      clearTimeout(pendingTimer);
      pendingTimer = undefined;
      pending = null;
    }
  }

  function openMenu(id: number, icon: HTMLElement) {
    const snapshot = browser;
    const tab = snapshot?.tabs.find((entry) => entry.id === id);
    if (!snapshot || !tab) {
      return false;
    }
    const displays = displayTargets(snapshot, tab);
    if (displays.length === 0) {
      return false;
    }
    const opened = { tab, anchor: icon.getBoundingClientRect(), displays };
    menu = opened;
    void displayNames().then((monitors) => {
      if (menu === opened && monitors.length > 0) {
        menu = { ...opened, displays: displayTargets(snapshot, tab, monitors) };
      }
    });
    return true;
  }

  function send(action: PluginBrowserAction) {
    void webCompanion.action(action);
  }
</script>

{#snippet favicon(tab: BrowserTab)}
  {@const iconUrl = tab.favicon && !brokenFavicons.has(tab.favicon) ? tab.favicon : null}
  <span
    class="favicon"
    aria-hidden="true"
    data-tab-icon
  >
    {#if iconUrl}
      <img
        src={iconUrl}
        alt=""
        width="20"
        height="20"
        draggable={false}
        onerror={() => {
          brokenFavicons.add(iconUrl);
        }}
      />
    {:else}
      {tab.title.trim().charAt(0).toUpperCase() || '·'}
    {/if}
  </span>
{/snippet}

{#snippet tabRow(tab: BrowserTab)}
  <div
    class="tab"
    class:pinned={tab.pinned}
    class:current={tab.id === active}
    class:pressing={tab.id === gestures?.pressing}
    class:dragging={tab.id === gestures?.dragging}
    data-drop={tab.id === gestures?.drop?.anchor ? gestures.drop.side : undefined}
    data-drop-axis={tab.id === gestures?.drop?.anchor ? gestures.drop.axis : undefined}
    data-tab-id={tab.id}
    data-tab-lane={`${tab.window}:${tab.group ?? (tab.pinned ? 'pinned' : 'ungrouped')}`}
  >
    <span
      class="ripple-layer"
      aria-hidden="true"
    ></span>
    <button
      type="button"
      class="select"
      data-tab-select
      aria-label={tab.pinned ? tab.title || 'New tab' : undefined}
      title={tab.title}
      aria-pressed={tab.id === active}
      aria-keyshortcuts={`${horizontal ? 'Alt+ArrowLeft Alt+ArrowRight' : 'Alt+ArrowUp Alt+ArrowDown'}${multiDisplay ? ' Shift+F10' : ''}`}
      onpointerdown={(event) => {
        if (event.isPrimary && event.button === 0) {
          lastPress = { tab: tab.id, x: event.clientX, y: event.clientY };
        }
      }}
      onkeydown={(event) => gestures?.key(event)}
      onclick={(event) => select(tab.id, event.currentTarget)}
    >
      {@render favicon(tab)}
      {#if !tab.pinned}
        <span class="title">{tab.title || 'New tab'}</span>
      {/if}
    </button>
    {#if !tab.pinned}
      <button
        type="button"
        class="close"
        aria-label={`Close ${tab.title || 'tab'}`}
        onclick={() => send({ kind: 'close_tab', tab: tab.id })}
      >
        <Icon
          name="X"
          size={16}
        />
      </button>
    {/if}
  </div>
{/snippet}

<div
  bind:this={viewport}
  bind:clientWidth={viewportWidth}
  bind:clientHeight={viewportHeight}
  data-swipe-x={horizontal ? 'true' : undefined}
  class="tile-content browser-tabs"
  class:horizontal
  class:multi={!horizontal && columns > 1}
  style:--cols={columns}
  role="region"
  aria-label="Browser tabs"
>
  {#if !browser || windows.length === 0}
    <div
      class="empty"
      role="status"
    >
      <Icon
        name={browser ? 'AppWindow' : 'Unplug'}
        size={20}
      />
      <span class="text-center">{browser ? 'No tabs' : 'WebCompanion not connected'}</span>
    </div>
  {/if}
  <div
    bind:this={track}
    class="track"
  >
    {#each windows as window, index (window.id)}
      <section
        class="window"
        aria-label={`Window ${index + 1}`}
      >
        {#if window.pinned.length}
          <div
            class="pinned-strip"
            role="group"
            aria-label="Pinned tabs"
          >
            {#each window.pinned as tab (tab.id)}
              {@render tabRow(tab)}
            {/each}
          </div>
        {/if}
        {#each window.rows as row (row.kind === 'tab' ? `tab-${row.tab.id}` : `group-${row.group.id}`)}
          {#if row.kind === 'tab'}
            {@render tabRow(row.tab)}
          {:else}
            <div
              class="group"
              class:folded={row.tabs.length === 0}
              role="group"
              aria-label={row.group.title || 'Tab group'}
              style:--group={colors[row.group.color]}
            >
              <button
                type="button"
                class="group-header"
                aria-expanded={!row.group.collapsed}
                onclick={() =>
                  send({ kind: 'group', group: row.group.id, collapsed: !row.group.collapsed })}
              >
                <span
                  class="swatch"
                  aria-hidden="true"
                ></span>
                <span class="title">{row.group.title || 'Tab group'}</span>
                <Icon
                  name={row.group.collapsed ? 'ChevronRight' : 'ChevronDown'}
                  size={16}
                />
              </button>
              {#each row.tabs as tab (tab.id)}
                {@render tabRow(tab)}
              {/each}
            </div>
          {/if}
        {/each}
      </section>
    {/each}
  </div>
</div>
{#if menu && browser}
  {@const { tab } = menu}
  <DisplayMenu
    title={tab.title}
    anchor={menu.anchor}
    displays={menu.displays}
    onchoose={(display) => send({ kind: 'move_tab_to_display', tab: tab.id, display })}
    onclose={() => (menu = null)}
  />
{/if}

<style>
  .browser-tabs {
    --pad: 6px;
    --row: 52px;
    --gap: 4px;
    --inner: max(8px, calc(var(--tile-radius, 22px) - var(--pad)));
    width: 100%;
    height: 100%;
    container-type: size;
    touch-action: none;
    user-select: none;
  }
  .track {
    display: flex;
    flex-direction: column;
    gap: var(--gap);
    padding: var(--pad);
    will-change: transform;
    contain: layout style;
  }
  .window {
    display: grid;
    gap: var(--gap);
    min-width: 0;
  }
  .window + .window {
    padding-top: calc(var(--pad) + var(--gap));
    border-top: 1px solid var(--border);
  }
  .tab {
    position: relative;
    display: flex;
    align-items: stretch;
    min-width: 0;
    height: var(--row);
    border-radius: var(--inner);
    color: var(--muted-foreground);
    transition:
      background-color 120ms ease-out,
      color 120ms ease-out,
      transform 120ms ease-out;
  }
  .ripple-layer {
    position: absolute;
    inset: 0;
    z-index: 0;
    overflow: hidden;
    border-radius: inherit;
    pointer-events: none;
  }
  .ripple-layer :global(.ripple-wave) {
    position: absolute;
    border-radius: 50%;
    background: #fff;
    pointer-events: none;
  }
  .select,
  .close,
  .group-header {
    all: unset;
    position: relative;
    z-index: 1;
    box-sizing: border-box;
    display: flex;
    align-items: center;
    cursor: pointer;
    -webkit-tap-highlight-color: transparent;
  }
  .select {
    flex: 1;
    min-width: 0;
    gap: 10px;
    padding-inline: 12px 4px;
    border-radius: inherit;
  }
  .close {
    flex: none;
    justify-content: center;
    width: 48px;
    border-radius: inherit;
    opacity: 0.55;
  }
  .close:active {
    opacity: 1;
    background: color-mix(in oklab, var(--foreground) 8%, transparent);
  }
  .tab.pressing:not(.dragging) {
    background: color-mix(in oklab, var(--foreground) 6%, transparent);
  }
  .tab.current.pressing:not(.dragging) {
    background: color-mix(in oklab, var(--foreground) 12%, var(--tile-surface));
  }
  .select:focus-visible,
  .close:focus-visible,
  .group-header:focus-visible {
    outline: 2px solid var(--ring);
    outline-offset: -2px;
  }
  .title {
    min-width: 0;
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
    font: 500 15px/20px var(--font-sans);
  }
  .favicon {
    position: relative;
    display: grid;
    place-items: center;
    flex: none;
    width: 28px;
    height: 28px;
    border-radius: 8px;
    background: color-mix(in oklab, var(--foreground) 8%, transparent);
    font: 600 13px/1 var(--font-display);
    color: var(--foreground);
  }
  .favicon img {
    width: 20px;
    height: 20px;
    object-fit: contain;
  }
  /* A long press on the icon's whole corner of the row opens the display menu, not just on the 28 px glyph. */
  .tab:not(.pinned) .favicon::before {
    content: '';
    position: absolute;
    inset: -12px -5px -12px -12px;
  }
  .tab.current {
    color: var(--foreground);
    background: color-mix(in oklab, var(--foreground) 8%, var(--tile-surface));
    box-shadow:
      0 1px 2px rgb(0 0 0 / 0.3),
      0 2px 6px rgb(0 0 0 / 0.2);
  }
  .tab.current .close {
    opacity: 0.9;
  }
  .pinned-strip {
    display: flex;
    flex-wrap: wrap;
    gap: var(--gap);
  }
  .tab.pinned {
    width: var(--row);
  }
  .tab.pinned:not(.current) {
    background: color-mix(in oklab, var(--foreground) 5%, transparent);
  }
  .tab.pinned .select {
    justify-content: center;
    padding: 0;
  }
  .group {
    display: grid;
    gap: var(--gap);
    padding: var(--gap);
    border-radius: calc(var(--inner) + var(--gap));
    background: color-mix(in oklab, var(--group) 7%, transparent);
  }
  .group-header {
    gap: 10px;
    min-height: 48px;
    padding-inline: 16px 14px;
    border-radius: var(--inner);
    color: var(--muted-foreground);
    font: 600 14px/20px var(--font-sans);
  }
  .group-header .title {
    flex: 1;
    font: inherit;
  }
  .swatch {
    flex: none;
    width: 10px;
    height: 10px;
    border-radius: 50%;
    background: var(--group);
  }
  .group-header:active {
    background: color-mix(in oklab, var(--group) 12%, transparent);
  }
  .tab.dragging {
    z-index: 2;
    transform: scale(1.03);
    color: var(--foreground);
    background: color-mix(in oklab, var(--foreground) 12%, var(--tile-surface));
    box-shadow:
      0 2px 4px rgb(0 0 0 / 0.3),
      0 12px 28px rgb(0 0 0 / 0.45);
  }
  .tab[data-drop]::after {
    content: '';
    position: absolute;
    z-index: 3;
    inset: calc(var(--gap) / -2 - 1.5px) 6px auto;
    height: 3px;
    border-radius: 2px;
    background: var(--ring);
    pointer-events: none;
  }
  .tab[data-drop='after']::after {
    inset: auto 6px calc(var(--gap) / -2 - 1.5px);
  }
  .tab[data-drop-axis='x']::after {
    inset: 6px auto 6px calc(var(--gap) / -2 - 1.5px);
    width: 3px;
    height: auto;
  }
  .tab[data-drop-axis='x'][data-drop='after']::after {
    inset: 6px calc(var(--gap) / -2 - 1.5px) 6px auto;
  }
  .multi {
    --row: 46px;
  }
  .multi .window,
  .multi .group {
    grid-template-columns: repeat(var(--cols), minmax(0, 1fr));
  }
  .multi .pinned-strip,
  .multi .group,
  .multi .group-header {
    grid-column: 1 / -1;
  }
  .multi .select {
    gap: 8px;
    padding-inline: 10px 2px;
  }
  .multi .close {
    width: 40px;
  }
  .multi .title {
    font-size: 14px;
    line-height: 18px;
  }
  .multi .group-header {
    min-height: 40px;
    padding-inline: 12px 10px;
  }
  .horizontal .track {
    display: grid;
    grid-auto-flow: column;
    grid-template-rows: repeat(auto-fill, var(--row));
    align-content: center;
    width: max-content;
    height: 100%;
    box-sizing: border-box;
  }
  .horizontal .window,
  .horizontal .pinned-strip,
  .horizontal .group {
    display: grid;
    grid-row: 1 / -1;
    grid-template-rows: subgrid;
    grid-auto-flow: column;
  }
  .horizontal .window + .window {
    padding: 0 0 0 calc(var(--pad) + var(--gap));
    border-top: 0;
    border-left: 1px solid var(--border);
  }
  .horizontal .tab:not(.pinned) {
    width: clamp(176px, 44cqw, 280px);
  }
  .horizontal .group {
    padding: 0 var(--gap);
  }
  /* A collapsed group is one cell; spanning every row would leave an empty tray. */
  .horizontal .group.folded {
    grid-row: auto;
    grid-template-rows: none;
  }
  .horizontal .group-header {
    min-height: 0;
    height: var(--row);
  }
  .empty {
    position: absolute;
    inset: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 8px;
    padding-inline: 16px;
    color: var(--muted-foreground);
    font-size: 14px;
    pointer-events: none;
  }
  .empty > :global(svg) {
    flex: none;
  }
  @media (prefers-reduced-motion: reduce) {
    .tab {
      transition: none;
    }
    .tab.dragging {
      transform: none;
    }
  }
  @media (forced-colors: active) {
    .tab.current,
    .tab.dragging {
      outline: 2px solid Highlight;
    }
  }
</style>
