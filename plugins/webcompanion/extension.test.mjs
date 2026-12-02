// Guards the extension's trust boundaries: the pairing proof the Rust bridge checks, page media reports and website URLs.
import { createHmac } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { answer, isMedia, isPointerDone, isUnpairFrame, website } from './extension/protocol.js';
import { mediaSuspended, suspendMedia } from './extension/suspend.js';
import { restoreSplitTab, splitTab } from './extension/split-tab.js';

const extension = 'cnojhdmglpjodgblffallbibdifemkop';
globalThis.chrome = { runtime: { id: extension } };

it('replaces a closed split tab and keeps other tabs in its window on restore', async () => {
  const storage = {};
  let tabs = [];
  let nextId = 0;
  const closeTab = (id) => {
    tabs = tabs.filter((tab) => tab.id !== id);
  };
  vi.stubGlobal('chrome', {
    runtime: { getURL: (file) => `chrome-extension://${extension}/${file}` },
    storage: {
      session: {
        get: (key) => ({ [key]: storage[key] }),
        set: (record) => Object.assign(storage, record),
        remove: (key) => delete storage[key],
      },
    },
    tabs: { query: () => tabs, remove: closeTab },
    windows: {
      create: ({ url }) => {
        const id = ++nextId;
        const tab = { id, url, windowId: id };
        tabs.push(tab);
        return { id, tabs: [tab] };
      },
    },
  });
  try {
    const action = {
      kind: 'split_tab',
      session: 'a'.repeat(32),
      url: 'https://example.org/',
      bounds: { left: 0, top: 0, width: 800, height: 600 },
    };
    expect(await splitTab(action)).toBe(true);
    const original = tabs[0];
    closeTab(original.id);
    expect(await splitTab(action)).toBe(true);
    expect(tabs).toHaveLength(1);
    const replacement = tabs[0];
    expect(replacement.id).not.toBe(original.id);
    expect(replacement.url).toBe(action.url);
    const sibling = { id: 99, url: 'https://example.org/work', windowId: replacement.windowId };
    tabs.push(sibling);

    expect(await restoreSplitTab({ kind: 'restore_split_tab', session: action.session })).toBe(
      true,
    );
    expect(tabs).toEqual([sibling]);
  } finally {
    vi.unstubAllGlobals();
  }
});

it('signs the same transcript as pairing.rs and accepts only the bridge proof', async () => {
  const greeting = { v: 3, mode: 'pair', nonce: 'a'.repeat(32) };
  const challenge = { nonce: 'b'.repeat(32) };
  const transcript = `supadashboard-browser-v3:pair:${extension}:${greeting.nonce}:${challenge.nonce}`;
  const sign = (role) =>
    createHmac('sha256', '123456').update(`${role}:${transcript}`).digest('hex');
  const { proof, confirm } = await answer(greeting, challenge, '123456');
  expect(proof).toBe(sign('client'));
  await expect(confirm({ kind: 'ready', proof: sign('client') })).rejects.toThrow();
  expect(await confirm({ kind: 'ready', proof: sign('server') })).toBe(sign('credential'));
});

it('accepts only bounded media reports from pages', () => {
  expect([null, { paused: true, rate: 0 }, { paused: false, rate: 16 }].every(isMedia)).toBe(true);
  for (const media of [
    undefined,
    { paused: 'no', rate: 1 },
    { paused: false, rate: 0.01 },
    { paused: false, rate: 17 },
    { paused: false, rate: 1, extra: true },
  ]) {
    expect(isMedia(media)).toBe(false);
  }
});

it('forgets a disconnected credential only for a signed revocation of this login', async () => {
  const secret = 'd'.repeat(64);
  const greeting = { v: 3, mode: 'auth', nonce: 'a'.repeat(32) };
  const challenge = { nonce: 'b'.repeat(32) };
  const transcript = `supadashboard-browser-v3:auth:${extension}:${greeting.nonce}:${challenge.nonce}`;
  const key = createHmac('sha256', secret).update('revocation').digest('hex');
  const proof = createHmac('sha256', key).update(`revoked:${transcript}`).digest('hex');
  const revoked = { kind: 'revoked', proof };
  const { confirm } = await answer(greeting, challenge, secret);
  await expect(confirm(revoked)).resolves.toBeNull();
  await expect(confirm({ ...revoked, proof: '0'.repeat(64) })).rejects.toThrow();
  await expect(confirm({ ...revoked, extra: true })).rejects.toThrow();
  const next = await answer(greeting, { nonce: 'c'.repeat(32) }, secret);
  await expect(next.confirm(revoked)).rejects.toThrow();
  expect(isUnpairFrame({ kind: 'unpaired' }, 'unpaired')).toBe(true);
  expect(isUnpairFrame({ kind: 'unpaired', extra: true }, 'unpaired')).toBe(false);
});

it('passes only plain http and https websites', () => {
  expect(website('https://example.org/a')).toBe('https://example.org/a');
  for (const url of [
    'javascript:alert(1)',
    'chrome://settings',
    'https://user:pw@example.org',
    'nope',
  ]) {
    expect(website(url)).toBeNull();
  }
});

it('a malformed or stale page acknowledgement cannot complete pointer motion', () => {
  const done = { kind: 'pointer_done', id: 4, ok: true };
  expect(isPointerDone(done, 4)).toBe(true);
  expect(isPointerDone(done, 5)).toBe(false);
  expect(isPointerDone({ ...done, ok: 'true' }, 4)).toBe(false);
  expect(isPointerDone({ ...done, extra: true }, 4)).toBe(false);
});

it('suspends media without hanging on frozen, discarded or stalled tabs', async () => {
  vi.useFakeTimers();
  try {
    const session = {};
    const scripted = [];
    const updated = [];
    globalThis.chrome = {
      runtime: { id: extension },
      storage: {
        session: {
          get: async (k) => ({ [k]: session[k] }),
          set: async (entries) => Object.assign(session, entries),
        },
      },
      tabs: {
        query: async () => [
          { id: 1, url: 'https://video.example/', status: 'complete', audible: true },
          { id: 2, url: 'https://frozen.example/', status: 'complete', frozen: true },
          { id: 3, url: 'https://discarded.example/', status: 'complete', discarded: true },
          { id: 4, url: 'https://hung.example/', status: 'complete', audible: true },
        ],
        update: async (id, change) => {
          updated.push([id, change]);
        },
      },
      scripting: {
        executeScript: ({ target }) => {
          scripted.push(target);
          if (target.tabId === 1 && target.frameIds) {
            return Promise.resolve([{ frameId: 0, result: true }]);
          }
          return new Promise(() => {});
        },
      },
    };

    const operation = suspendMedia('on');
    await vi.advanceTimersByTimeAsync(1500);
    await expect(operation).resolves.toBe(true);
    expect(scripted.every((target) => target.tabId === 1 || target.tabId === 4)).toBe(true);
    expect(updated).toEqual([[4, { muted: true }]]);
    expect(await mediaSuspended()).toBe(true);
    expect(session.webcompanionSuspendedMedia).toEqual({
      1: { paused: true, muted: false },
      4: { paused: false, muted: true },
    });
  } finally {
    vi.useRealTimers();
    globalThis.chrome = { runtime: { id: extension } };
  }
});
