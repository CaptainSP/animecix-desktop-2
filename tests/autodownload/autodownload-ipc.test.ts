import { describe, it, expect, vi, beforeEach } from 'vitest';

const handlers = new Map<string, (...args: unknown[]) => unknown>();
vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, fn: (...args: unknown[]) => unknown) => handlers.set(channel, fn),
    removeHandler: (channel: string) => handlers.delete(channel),
  },
}));

import { parsePrefInput, parseSettingsInput, registerAutoDownloadIpc } from '../../src/autodownload/autodownload.ipc';
import { SiteApi } from '../../src/autodownload/site-api';
import { FakeStore } from './fake-store';

describe('autodownload IPC input validation', () => {
  it('rejects bad title ids and keeps unspecified fields', () => {
    expect(parsePrefInput({ titleId: '../1' }, null)).toBeNull();
    expect(parsePrefInput(null, null)).toBeNull();
    const existing = { titleId: '5', enabled: true, translator: 'T', quality: '720' as const, titleName: 'S' };
    expect(parsePrefInput({ titleId: '5', enabled: false }, existing)).toEqual({ ...existing, enabled: false });
    expect(parsePrefInput({ titleId: 5, quality: 'nope' }, null)?.quality).toBe('best');
  });

  it('clamps the disk limit', () => {
    expect(parseSettingsInput({ maxBytes: 10 }).maxBytes).toBe(1024 * 1024 * 1024);
    expect(parseSettingsInput({ deleteWatched: true })).toEqual({ deleteWatched: true });
    expect(parseSettingsInput('x')).toEqual({});
  });
});

describe('registerAutoDownloadIpc', () => {
  let store: FakeStore;
  const autoDownload = { processDue: vi.fn(async () => undefined) };
  const sync = { report: vi.fn(() => true), setAccount: vi.fn() };

  beforeEach(() => {
    handlers.clear();
    store = new FakeStore();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    registerAutoDownloadIpc(store, autoDownload as any, sync as any);
  });

  it('stores a preference and kicks the queue', async () => {
    const pref = await handlers.get('autodownload:setPref')?.({}, { titleId: '5', enabled: true, translator: 'T' });
    expect(pref).toMatchObject({ titleId: '5', enabled: true, translator: 'T', quality: 'best' });
    expect(store.prefs.get('5')?.enabled).toBe(true);
    expect(autoDownload.processDue).toHaveBeenCalled();
  });

  it('validates the sync account', async () => {
    expect(await handlers.get('sync:setAccount')?.({}, { userId: 'abc' })).toBe(false);
    expect(await handlers.get('sync:setAccount')?.({}, { userId: '12', recordHistory: false })).toBe(true);
    expect(sync.setAccount).toHaveBeenCalledWith({ userId: '12', recordHistory: false });
    expect(await handlers.get('sync:setAccount')?.({}, null)).toBe(true);
  });
});

describe('SiteApi.post', () => {
  it('echoes the XSRF cookie and seeds it when missing', async () => {
    let cookie: string | null = null;
    const fetch = vi.fn(async (url: string) => {
      if (url.endsWith('/secure/notifications/subscriptions')) cookie = 'tok';
      return { status: 200, ok: true, json: async () => ({}) };
    });
    const api = new SiteApi({ siteUrl: 'https://animecix.tv', fetch, getCookie: async () => cookie });
    const res = await api.post('/secure/history/put-title', { id: 1 });
    expect(res.kind).toBe('ok');
    const last = fetch.mock.calls.at(-1) as unknown as [string, { headers: Record<string, string>; method: string }];
    expect(last[0]).toBe('https://animecix.tv/secure/history/put-title');
    expect(last[1].method).toBe('POST');
    expect(last[1].headers['X-XSRF-TOKEN']).toBe('tok');
  });

  it('maps 401 and network failures', async () => {
    const api401 = new SiteApi({ siteUrl: 'https://a.tv', fetch: async () => ({ status: 401, ok: false, json: async () => ({}) }), getCookie: async () => 't' });
    expect((await api401.post('/x', {})).kind).toBe('auth');
    const apiNet = new SiteApi({ siteUrl: 'https://a.tv', fetch: async () => { throw new Error('offline'); }, getCookie: async () => 't' });
    expect((await apiNet.post('/x', {})).kind).toBe('network');
  });
});
