import type { ControlConfig, PluginBrowserSnapshot } from '@supadashboard/kit';

type Browser = Extract<PluginBrowserSnapshot, { kind: 'connected' }>;
export type BrowserTab = Browser['tabs'][number];
type Group = Browser['groups'][number];
type GroupRow = { kind: 'group'; group: Group; tabs: BrowserTab[] };
type Window = {
  id: number;
  pinned: BrowserTab[];
  rows: (GroupRow | { kind: 'tab'; tab: BrowserTab })[];
};

export const tabOrientation = (options: ControlConfig['options']) =>
  options?.tabOrientation === 'horizontal' ? 'horizontal' : 'vertical';

export function verticalRowCount(windows: readonly Window[]): number {
  let count = 0;
  for (const win of windows) {
    if (win.pinned.length > 0) {
      count += 1;
    }
    for (const row of win.rows) {
      count += row.kind === 'tab' ? 1 : 1 + row.tabs.length;
    }
  }
  return count;
}

/** Picks 1..3 columns for vertical lists so overflowing tab strips pack compactly without cramping titles. */
export function verticalColumns(width: number, height: number, rowCount: number): number {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width < 360 || height <= 0) {
    return 1;
  }
  const singleCapacity = Math.max(1, Math.floor((height - 12) / 56));
  if (rowCount <= singleCapacity) {
    return 1;
  }
  const maxCols = width >= 760 ? 3 : 2;
  return maxCols >= 3 && rowCount > singleCapacity * 2 ? 3 : 2;
}

export function tabWindows(browser: Browser | null): Window[] {
  if (!browser) {
    return [];
  }
  const windows = new Map<number, Window>();
  const groups = new Map(browser.groups.map((group) => [group.id, group]));
  const grouped = new Map<number, GroupRow>();
  for (const tab of browser.tabs) {
    let window = windows.get(tab.window);
    if (!window) {
      window = { id: tab.window, pinned: [], rows: [] };
      windows.set(tab.window, window);
    }
    if (tab.pinned) {
      window.pinned.push(tab);
      continue;
    }
    const group = tab.group === null ? undefined : groups.get(tab.group);
    if (!group) {
      window.rows.push({ kind: 'tab', tab });
      continue;
    }
    let row = grouped.get(group.id);
    if (!row) {
      row = { kind: 'group', group, tabs: [] };
      grouped.set(group.id, row);
      window.rows.push(row);
    }
    if (!group.collapsed || tab.active) {
      row.tabs.push(tab);
    }
  }
  return [...windows.values()];
}

/** `next` with each unchanged tab kept as its previous object, so a title or icon update rerenders one row. */
export function reuseTabs(previous: PluginBrowserSnapshot, next: PluginBrowserSnapshot) {
  if (previous.kind !== 'connected' || next.kind !== 'connected') {
    return next;
  }
  const old = new Map(previous.tabs.map((tab) => [tab.id, tab]));
  const same = (a: BrowserTab, b: BrowserTab) =>
    (Object.keys(b) as (keyof BrowserTab)[]).every((key) => a[key] === b[key]);
  return {
    ...next,
    tabs: next.tabs.map((tab) => {
      const before = old.get(tab.id);
      return before && same(before, tab) ? before : tab;
    }),
  };
}
