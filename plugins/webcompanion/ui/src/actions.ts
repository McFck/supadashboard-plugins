import {
  ActionFailure,
  ownerAction,
  pluginBrowser,
  runSplit,
  splitActionParams,
  type PluginApi,
  type PluginBrowserAction,
} from '@supadashboard/kit';
import { webCompanion } from './webcompanion.svelte';
import { matchDisplays } from './display-targets';

type Action = Parameters<PluginApi['registerAction']>[0];
type FixedAction = [string, string, PluginBrowserAction, string?];
const splitTaskbarCover =
  'splitTaskbarCover' in pluginBrowser && pluginBrowser.splitTaskbarCover === true;

const splitTab: Action = {
  id: 'webcompanion.tab.split',
  title: 'Split browser tab',
  params: [
    ...(splitActionParams ?? []),
    { key: 'url', label: 'URL', type: 'text', visible: (args) => args.mode !== 'exit' },
  ],
  bindableVariable: () => 'display.split',
  async run(args, context) {
    if (context?.signal.aborted) {
      return;
    }
    if (args.mode === 'exit') {
      await runSplit(args, context);
      return;
    }
    const input = typeof args.url === 'string' ? args.url.trim() : '';
    let parsed: URL;
    try {
      parsed = new URL(input);
    } catch {
      throw new ActionFailure('Enter a valid HTTP or HTTPS URL');
    }
    const url = parsed.href;
    if (
      !['https:', 'http:'].includes(parsed.protocol) ||
      parsed.username ||
      parsed.password ||
      input.includes('\\') ||
      new TextEncoder().encode(url).length > 2048
    ) {
      throw new ActionFailure('Enter a valid HTTP or HTTPS URL');
    }
    await runSplit(args, context, {
      id: `webcompanion.tab.split:${url}`,
      prepare: () =>
        webCompanion.execute({
          kind: 'check_tab_split',
          ...(splitTaskbarCover ? { cover: true } : {}),
        }),
      async place(session, bounds, monitor, screens) {
        const browser = webCompanion.snapshot;
        if (browser.kind !== 'connected') {
          throw new ActionFailure('WebCompanion is offline');
        }
        const monitors = screens.map((screen) => ({
          label: screen.name,
          left: screen.position.x,
          top: screen.position.y,
          ...screen.size,
          scaleFactor: screen.scaleFactor,
        }));
        const display = [...matchDisplays(browser.displays, monitors)].find(
          ([, screen]) => screen.label === monitor.name,
        )?.[0].bounds;
        if (!display) {
          throw new ActionFailure('Could not match the split display in the browser');
        }
        const x = (offset: number) => Math.round((offset * display.width) / monitor.size.width);
        const y = (offset: number) => Math.round((offset * display.height) / monitor.size.height);
        const offsetX = bounds.x - monitor.position.x;
        const offsetY = bounds.y - monitor.position.y;
        await webCompanion.execute({
          kind: 'split_tab',
          session,
          url,
          bounds: {
            left: display.left + x(offsetX),
            top: display.top + y(offsetY),
            width: x(offsetX + bounds.width) - x(offsetX),
            height: y(offsetY + bounds.height) - y(offsetY),
          },
          ...(splitTaskbarCover && {
            cover: { left: bounds.x, top: bounds.y, width: bounds.width, height: bounds.height },
          }),
        });
      },
      restore: (session) => webCompanion.execute({ kind: 'restore_split_tab', session }),
    });
  },
};

const fixed: FixedAction[] = [
  ['tab.next', 'Next tab', { kind: 'tab', input: 'next' }],
  ['tab.previous', 'Previous tab', { kind: 'tab', input: 'previous' }],
  ['tab.new', 'New tab', { kind: 'tab', input: 'new' }],
  ['tab.close', 'Close tab', { kind: 'tab', input: 'close' }],
  ['tab.reopen', 'Reopen closed tab', { kind: 'tab', input: 'reopen' }],
  ['page.back', 'Back', { kind: 'page', input: { kind: 'back' } }],
  ['page.forward', 'Forward', { kind: 'page', input: { kind: 'forward' } }],
  ['page.reload', 'Reload page', { kind: 'page', input: { kind: 'reload' } }],
  ['page.top', 'Scroll to top', { kind: 'page', input: { kind: 'top' } }],
  ['page.bottom', 'Scroll to bottom', { kind: 'page', input: { kind: 'bottom' } }],
  ['page.pageUp', 'Page up', { kind: 'page', input: { kind: 'page_up' } }],
  ['page.pageDown', 'Page down', { kind: 'page', input: { kind: 'page_down' } }],
  ['media.play', 'Play browser media', { kind: 'media', input: { kind: 'play' } }],
  ['media.pause', 'Pause browser media', { kind: 'media', input: { kind: 'pause' } }],
  [
    'media.toggle',
    'Play or pause browser media',
    { kind: 'media', input: { kind: 'toggle' } },
    'playing',
  ],
  ['media.back10', 'Back 10 seconds', { kind: 'media', input: { kind: 'seek', seconds: -10 } }],
  [
    'media.forward10',
    'Forward 10 seconds',
    { kind: 'media', input: { kind: 'seek', seconds: 10 } },
  ],
  ['media.fullscreen', 'Fullscreen video window', { kind: 'media', input: { kind: 'fullscreen' } }],
  ['window.fullscreen', 'Fullscreen browser', { kind: 'window_fullscreen' }],
];

export const browserActions: Action[] = [
  ...(typeof runSplit === 'function' ? [splitTab] : []),
  {
    id: 'webcompanion.open',
    title: 'Open website',
    params: [
      { key: 'url', label: 'URL', type: 'text' },
      {
        key: 'destination',
        label: 'Open in',
        type: 'select',
        default: 'new',
        suggestions: [
          { value: 'new', label: 'New tab' },
          { value: 'current', label: 'Current tab' },
        ],
      },
    ],
    run: ownerAction('WebCompanion', (args) => {
      const destination = args.destination ?? 'new';
      if (typeof args.url !== 'string') {
        throw new ActionFailure('Enter a valid HTTP or HTTPS URL');
      }
      if (destination !== 'new' && destination !== 'current') {
        throw new ActionFailure('Choose a tab destination');
      }
      return webCompanion.execute({ kind: 'open', url: args.url, destination });
    }),
  },
  ...fixed.map(([id, title, action, variable]) => ({
    id: `webcompanion.${id}`,
    title,
    bindableVariable: variable ? () => `webcompanion.${variable}` : undefined,
    run: ownerAction('WebCompanion', () => webCompanion.execute(action)),
  })),
  {
    id: 'webcompanion.media.seek',
    title: 'Skip browser media',
    params: [
      { key: 'seconds', label: 'Seconds', type: 'number', default: 10, min: -600, max: 600 },
    ],
    run: ownerAction('WebCompanion', (args) => {
      const seconds = args.seconds ?? 10;
      if (typeof seconds !== 'number' || !Number.isInteger(seconds) || Math.abs(seconds) > 600) {
        throw new ActionFailure('Enter a whole number of seconds from −600 to 600');
      }
      return webCompanion.execute({ kind: 'media', input: { kind: 'seek', seconds } });
    }),
  },
  {
    id: 'webcompanion.media.speed',
    title: 'Browser playback speed',
    params: [
      {
        key: 'rate',
        label: 'Speed',
        type: 'select',
        default: '1',
        suggestions: [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2].map((rate) => ({
          value: String(rate),
          label: `${rate}×`,
        })),
      },
    ],
    run: ownerAction('WebCompanion', (args) => {
      const rate = Number(args.rate ?? '1');
      if (!(rate >= 0.25 && rate <= 4)) {
        throw new ActionFailure('Choose a playback speed');
      }
      return webCompanion.execute({ kind: 'media', input: { kind: 'speed', rate } });
    }),
  },
  {
    id: 'webcompanion.media.suspend',
    title: 'Suspend browser media',
    bindableVariable: () => 'webcompanion.mediaSuspended',
    params: [
      {
        key: 'mode',
        label: 'Mode',
        type: 'select',
        default: 'toggle',
        suggestions: [
          { value: 'toggle', label: 'Toggle' },
          { value: 'on', label: 'Suspend' },
          { value: 'off', label: 'Resume' },
        ],
      },
    ],
    run: ownerAction('WebCompanion', (args) => {
      const mode = args.mode ?? 'toggle';
      if (mode !== 'toggle' && mode !== 'on' && mode !== 'off') {
        throw new ActionFailure('Choose a suspend mode');
      }
      return webCompanion.execute({ kind: 'suspend', mode });
    }),
  },
];
