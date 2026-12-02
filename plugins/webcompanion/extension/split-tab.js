import { fields, isHex, website } from './protocol.js';

const key = 'webcompanionSplitTab';
const maximum = 131072;

function validBounds(bounds) {
  return (
    fields(bounds, 'left', 'top', 'width', 'height') &&
    [bounds.left, bounds.top].every((n) => Number.isInteger(n) && Math.abs(n) <= maximum) &&
    [bounds.width, bounds.height].every((n) => Number.isInteger(n) && n > 0 && n <= maximum)
  );
}

const read = async () => (await chrome.storage.session.get(key))[key];

const markerUrl = (session) => `${chrome.runtime.getURL('split-window.html')}#${session}`;

async function removeMarker(session) {
  const url = markerUrl(session);
  const tabs = await chrome.tabs.query({ windowType: 'normal' });
  const markers = tabs.filter((tab) => (tab.pendingUrl || tab.url) === url).map((tab) => tab.id);
  if (markers.length) {
    await chrome.tabs.remove(markers);
  }
}

export async function splitWindowMarker(action) {
  if (
    !fields(action, 'kind', 'session', 'show') ||
    !isHex(action.session, 32) ||
    typeof action.show !== 'boolean'
  ) {
    return false;
  }
  if (!action.show) {
    await removeMarker(action.session);
    return true;
  }
  const current = await read();
  if (current?.session !== action.session) {
    return false;
  }
  const tabs = await chrome.tabs.query({ windowId: current.window });
  if (!tabs.some((tab) => tab.id === current.tab)) {
    return false;
  }
  const url = markerUrl(action.session);
  const marker = tabs.find((tab) => (tab.pendingUrl || tab.url) === url);
  if (marker) {
    await chrome.tabs.update(marker.id, { active: true });
  } else {
    await chrome.tabs.create({ windowId: current.window, url, active: true });
  }
  return true;
}

async function restore({ tab, window, origin }) {
  const tabs = await chrome.tabs.query({ windowType: 'normal' });
  if (!tabs.some((entry) => entry.id === tab && entry.windowId === window)) {
    // The user closed the tab or moved it out of the managed window.
    return;
  }
  if (!origin) {
    await chrome.tabs.remove(tab);
    return;
  }
  const windows = await chrome.windows.getAll({ windowTypes: ['normal'] });
  if (windows.some((entry) => entry.id === origin.window)) {
    const reorder = origin.pinned || origin.group >= 0;
    await chrome.tabs.move(tab, {
      windowId: origin.window,
      index: reorder ? -1 : origin.index,
    });
    if (origin.pinned) {
      // Chromium clears the pin when a tab moves between windows.
      await chrome.tabs.update(tab, { pinned: true });
    }
    if (origin.group >= 0) {
      const groups = await chrome.tabGroups.query({ windowId: origin.window });
      if (groups.some((group) => group.id === origin.group)) {
        await chrome.tabs.group({ tabIds: tab, groupId: origin.group });
      }
    }
    if (reorder && (await chrome.tabs.get(tab)).index !== origin.index) {
      await chrome.tabs.move(tab, { index: origin.index });
    }
  } else if (origin.placement) {
    // Detaching the last tab closes its original window, so recreate its placement.
    const { state, ...bounds } = origin.placement;
    // A minimized window can report off-screen sentinel coordinates on Windows.
    const restored = await chrome.windows.create({
      tabId: tab,
      ...(state === 'minimized' ? { state } : bounds),
    });
    await chrome.tabs.update(tab, { pinned: origin.pinned });
    if (state && state !== 'normal' && state !== 'minimized') {
      await chrome.windows.update(restored.id, { state });
    }
  }
}

export async function restoreSplitTab(action) {
  if (!fields(action, 'kind', 'session') || !isHex(action.session, 32)) {
    return false;
  }
  const current = await read();
  if (current?.session === action.session) {
    await removeMarker(action.session);
    await restore(current);
    await chrome.storage.session.remove(key);
  }
  return true;
}

async function priorPlacement(tab, tabs) {
  if (tabs.some((entry) => entry.windowId === tab.windowId && entry.id !== tab.id)) {
    return undefined;
  }
  const { left, top, width, height, state } = await chrome.windows.get(tab.windowId);
  return { left, top, width, height, state };
}

export async function splitTab(action) {
  if (
    !fields(action, 'kind', 'session', 'url', 'bounds') ||
    !isHex(action.session, 32) ||
    !validBounds(action.bounds) ||
    typeof action.url !== 'string' ||
    action.url.includes('\\') ||
    new TextEncoder().encode(action.url).length > 2048
  ) {
    return false;
  }
  const url = website(action.url);
  if (!url) {
    return false;
  }
  const current = await read();
  if (current?.session === action.session) {
    const tabs = await chrome.tabs.query({ windowType: 'normal' });
    if (tabs.some((tab) => tab.id === current.tab && tab.windowId === current.window)) {
      await chrome.windows.update(current.window, { state: 'normal', ...action.bounds });
      return true;
    }
    await chrome.storage.session.remove(key);
  } else if (current) {
    await removeMarker(current.session);
    await restore(current);
    await chrome.storage.session.remove(key);
  }

  const tabs = await chrome.tabs.query({ windowType: 'normal' });
  const matches = tabs.filter((tab) => website(tab.pendingUrl || tab.url) === url);
  const last =
    matches.length > 1
      ? await chrome.windows.getLastFocused({ windowTypes: ['normal'] }).catch(() => undefined)
      : undefined;
  const tab =
    matches.find((entry) => entry.windowId === last?.id && entry.active) ??
    matches.find((entry) => entry.windowId === last?.id) ??
    matches.sort((a, b) => a.windowId - b.windowId || a.index - b.index)[0];
  const origin = tab && {
    window: tab.windowId,
    index: tab.index,
    pinned: tab.pinned,
    group: tab.groupId,
    placement: await priorPlacement(tab, tabs),
  };
  const window = await chrome.windows.create({
    ...(tab ? { tabId: tab.id } : { url }),
    ...action.bounds,
  });
  const target =
    tab?.id ?? window.tabs?.[0]?.id ?? (await chrome.tabs.query({ windowId: window.id }))[0]?.id;
  if (target === undefined) {
    throw new Error('Could not identify the split tab');
  }
  const managed = { session: action.session, tab: target, window: window.id, origin };
  try {
    await chrome.storage.session.set({ [key]: managed });
  } catch (error) {
    await restore(managed);
    throw error;
  }
  return true;
}
