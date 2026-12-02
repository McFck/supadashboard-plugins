import { activeTab, selectTab, tabOrder } from './browser.js';
import { ensure, mediaTab } from './pages.js';
import { fields, idInRange, website } from './protocol.js';
import { splitTab, restoreSplitTab, splitWindowMarker } from './split-tab.js';
import { suspendMedia } from './suspend.js';

const GONE = Symbol('Tab closed');
let tabCommands = Promise.resolve();

async function existingTab(id) {
  return chrome.tabs.get(id).catch(() => {
    throw GONE;
  });
}

async function page(tab, action) {
  if (!tab?.url || !website(tab.url)) {
    return false;
  }
  await ensure(tab);
  return (await chrome.tabs.sendMessage(tab.id, action, { frameId: 0 })) === true;
}

async function fullscreen(windowId) {
  const window = await chrome.windows.get(windowId);
  await chrome.windows.update(windowId, {
    state: window.state === 'fullscreen' ? 'normal' : 'fullscreen',
  });
  return true;
}

const currentTab = async () =>
  activeTab(await chrome.tabs.query({ windowType: 'normal', active: true }));

async function select(id, pointer) {
  await existingTab(id);
  const tab = await chrome.tabs.update(id, { active: true });
  selectTab(tab);
  if (website(tab.url)) {
    await pointer.dispatch({ kind: 'pointer', tab: id, input: { kind: 'begin' } }).catch(() => {
      // A restricted or still-loading page can be selected even if it cannot show the pointer.
    });
  }
  return true;
}

async function cycle(tab, direction, pointer) {
  const [tabs, groups] = await Promise.all([
    chrome.tabs.query({ windowType: 'normal' }),
    chrome.tabGroups.query({ collapsed: true }),
  ]);
  const collapsed = new Set(groups.map((group) => group.id));
  const visible = tabs
    .filter((entry) => entry.active || !collapsed.has(entry.groupId))
    .sort(tabOrder);
  const index = visible.findIndex((entry) => entry.id === tab.id);
  if (index === -1) {
    throw GONE;
  }
  const target = visible[(index + direction + visible.length) % visible.length];
  if (target.id !== tab.id) {
    return select(target.id, pointer);
  }
  return true;
}

async function moveTab({ tab, anchor, side }) {
  if (tab === anchor || (side !== 'before' && side !== 'after')) {
    return false;
  }
  const [source, target] = await Promise.all([existingTab(tab), existingTab(anchor)]);
  if (
    source.windowId !== target.windowId ||
    source.groupId !== target.groupId ||
    source.pinned !== target.pinned
  ) {
    return false;
  }
  // The API takes the index after removing the source from the strip.
  const boundary = target.index + Number(side === 'after');
  const index = boundary - Number(source.index < boundary);
  if (index !== source.index) {
    await chrome.tabs.move(tab, { index });
  }
  return true;
}

/** Moves one tab into a new window maximized on `display`, then puts the touchpad on it. */
async function moveToDisplay({ tab, display }, pointer) {
  const [, screens] = await Promise.all([existingTab(tab), chrome.system.display.getInfo()]);
  const screen = screens.find((entry) => entry.id === display && entry.isEnabled);
  if (!screen) {
    return false;
  }
  // A maximized window cannot be created with bounds; it is placed on the display first.
  const { left, top, width, height } = screen.workArea;
  const window = await chrome.windows.create({ tabId: tab, left, top, width, height });
  await chrome.windows.update(window.id, { state: 'maximized' });
  return select(tab, pointer);
}

async function tabCommand(input, pointer) {
  const tab = await currentTab();
  switch (input) {
    case 'new':
      selectTab(await chrome.tabs.create({ windowId: tab?.windowId, active: true }));
      return true;
    case 'reopen': {
      const [closed] = await chrome.sessions.getRecentlyClosed({ maxResults: 1 });
      if (!closed?.tab?.sessionId || !tab) {
        return false;
      }
      const { tab: restored } = await chrome.sessions.restore(closed.tab.sessionId);
      if (restored && restored.windowId === tab.windowId) {
        selectTab(restored);
      }
      return Boolean(restored);
    }
    case 'close':
      if (!tab) {
        return false;
      }
      await chrome.tabs.remove(tab.id);
      return true;
    case 'next':
    case 'previous':
      return tab ? cycle(tab, input === 'next' ? 1 : -1, pointer) : false;
    default:
      return false;
  }
}

async function pageCommand(action) {
  const tab = await currentTab();
  if (!tab) {
    return false;
  }
  switch (action.input.kind) {
    case 'back':
      await chrome.tabs.goBack(tab.id);
      break;
    case 'forward':
      await chrome.tabs.goForward(tab.id);
      break;
    case 'reload':
      await chrome.tabs.reload(tab.id);
      break;
    default:
      return page(tab, action);
  }
  return true;
}

async function tabAction(action, pointer) {
  switch (action.kind) {
    case 'select_tab':
      return select(action.tab, pointer);
    case 'close_tab':
      await existingTab(action.tab);
      await chrome.tabs.remove(action.tab);
      return true;
    case 'move_tab':
      return moveTab(action);
    case 'group':
      await chrome.tabGroups.update(action.group, { collapsed: action.collapsed });
      return true;
    case 'move_tab_to_display':
      return moveToDisplay(action, pointer);
    case 'split_tab':
      return splitTab(action);
    case 'restore_split_tab':
      return restoreSplitTab(action);
    case 'split_window_marker':
      return splitWindowMarker(action);
    default:
      return tabCommand(action.input, pointer);
  }
}

async function run(action, pointer) {
  switch (action.kind) {
    case 'check_tab_split':
      return fields(action, 'kind') || (fields(action, 'kind', 'cover') && action.cover === true);
    case 'pointer':
      return pointer.dispatch(action);
    case 'tab':
    case 'select_tab':
    case 'close_tab':
    case 'move_tab':
    case 'move_tab_to_display':
    case 'split_tab':
    case 'restore_split_tab':
    case 'split_window_marker':
    case 'group': {
      const command = tabCommands.then(() => tabAction(action, pointer));
      // A failed tab command is reported by its own reply and must not block the next one.
      tabCommands = command.catch(() => {});
      return command;
    }
    case 'open': {
      const url = website(action.url);
      const tab = await currentTab();
      if (!url || !tab) {
        return false;
      }
      if (action.destination === 'current') {
        await chrome.tabs.update(tab.id, { url });
      } else if (action.destination === 'new') {
        await chrome.tabs.create({ windowId: tab.windowId, url, active: true });
      } else {
        return false;
      }
      return true;
    }
    case 'page':
      return pageCommand(action);
    case 'window_fullscreen': {
      const tab = await currentTab();
      return tab ? fullscreen(tab.windowId) : false;
    }
    case 'suspend':
      return suspendMedia(action.mode);
    case 'media': {
      const tabs = await chrome.tabs.query({ windowType: 'normal' });
      const player = mediaTab(tabs, await activeTab(tabs));
      if (!player) {
        return false;
      }
      const tab = await existingTab(player.id);
      if (action.input.kind === 'fullscreen') {
        return fullscreen(tab.windowId);
      }
      return page(tab, action);
    }
    default:
      return false;
  }
}

export function isCommand(message) {
  return (
    fields(message, 'kind', 'id', 'action') &&
    message.kind === 'command' &&
    idInRange(message.id, 0xffffffff)
  );
}

export async function reply({ id, action }, pointer) {
  try {
    return { kind: 'done', id, ok: await run(action, pointer) };
  } catch (error) {
    return { kind: 'done', id, ok: false, gone: error === GONE };
  }
}
