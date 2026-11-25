import { describe, it, expect, vi, beforeEach } from 'vitest';
import { OfflineSyncService, isWatched } from '../../src/offline-sync/OfflineSyncService';
import type { PostResult } from '../../src/autodownload/site-api';
import { FakeStore } from '../autodownload/fake-store';

describe('isWatched', () => {
  it('uses 90 % or the last 90 s', () => {
    expect(isWatched(1300, 1440)).toBe(true);
    expect(isWatched(1351, 1440)).toBe(true);
    expect(isWatched(600, 1440)).toBe(false);
    expect(isWatched(10, 0)).toBe(false);
  });
});

describe('OfflineSyncService', () => {
  let store: FakeStore;
  let now: number;
  let online: boolean;
  let post: ReturnType<typeof vi.fn<(path: string, body: unknown) => Promise<PostResult>>>;
  let svc: OfflineSyncService;

  beforeEach(() => {
    store = new FakeStore();
    store.account = { userId: '7', recordHistory: true };
    store.info.set('42_1_3', { animeTitle: 'Show', posterUrl: 'https://p' });
    now = 5000;
    online = true;
    post = vi.fn(async () => ({ kind: 'ok', body: {} }) as PostResult);
    svc = new OfflineSyncService({ store, post, isOnline: () => online, now: () => now });
  });

  it('rejects malformed reports', () => {
    expect(svc.report({ episodeId: '../x', time: 1, duration: 2 })).toBe(false);
    expect(svc.report({ episodeId: '42_1_3', time: Number.NaN, duration: 2 })).toBe(false);
    expect(svc.report({ episodeId: '42_1_3', time: 1, duration: 999999 })).toBe(false);
  });

  it('records progress and queues report-current-time with the latest position', () => {
    svc.report({ episodeId: '42_1_3', time: 100, duration: 1440 });
    svc.report({ episodeId: '42_1_3', time: 200, duration: 1440 });
    const progress = store.queue.filter((q) => q.kind === 'progress');
    expect(progress).toHaveLength(1);
    expect(JSON.parse(progress[0].payload)).toEqual({ titleId: 42, seasonNumber: 1, episodeNumber: 3, time: 200000, duration: 1440 });
    expect(store.progress.get('42_1_3')?.watched).toBe(false);
  });

  it('queues put-title exactly once when the episode becomes watched', () => {
    const onWatched = vi.fn();
    svc = new OfflineSyncService({ store, post, isOnline: () => online, now: () => now, onWatched });
    svc.report({ episodeId: '42_1_3', time: 1400, duration: 1440 });
    svc.report({ episodeId: '42_1_3', time: 1430, duration: 1440 });
    // Rewatch later: watched state sticks, no second put_title.
    svc.report({ episodeId: '42_1_3', time: 50, duration: 1440 });
    svc.report({ episodeId: '42_1_3', time: 1420, duration: 1440 });
    const puts = store.queue.filter((q) => q.kind === 'put_title');
    expect(puts).toHaveLength(1);
    const body = JSON.parse(puts[0].payload);
    expect(body).toMatchObject({ id: 42, name: 'Show', videos: [{ title_id: 42, season_num: 1, episode_num: 3 }] });
    expect(onWatched).toHaveBeenCalledTimes(1);
    expect(store.progress.get('42_1_3')?.watched).toBe(true);
  });

  it('does not queue anything without an account or with record_history off', () => {
    store.account = null;
    svc.report({ episodeId: '42_1_3', time: 1430, duration: 1440 });
    store.account = { userId: '7', recordHistory: false };
    svc.report({ episodeId: '42_1_3', time: 1430, duration: 1440 });
    expect(store.queue).toHaveLength(0);
    expect(store.progress.get('42_1_3')?.watched).toBe(true);
  });

  it('flushes through animecix-js history endpoints, put-title first, then never resends it', async () => {
    svc.report({ episodeId: '42_1_3', time: 1430, duration: 1440 });
    expect(await svc.flush()).toBe(2);
    expect(post.mock.calls.map((c) => c[0])).toEqual(['/secure/history/put-title', '/secure/history/report-current-time']);
    post.mockClear();
    expect(await svc.flush()).toBe(0);
    expect(post).not.toHaveBeenCalled();
  });

  it('only flushes items of the current account', async () => {
    svc.report({ episodeId: '42_1_3', time: 1430, duration: 1440 });
    store.account = { userId: '8', recordHistory: true };
    expect(await svc.flush()).toBe(0);
    expect(post).not.toHaveBeenCalled();
  });

  it('stops a running flush when the account changes and leaves the rest for its owner', async () => {
    svc.report({ episodeId: '42_1_3', time: 1430, duration: 1440 });
    post.mockImplementationOnce(async () => {
      // A signs out and B signs in while put-title is in flight.
      svc.setAccount({ userId: '8', recordHistory: true });
      return { kind: 'ok', body: {} } as PostResult;
    });
    await svc.flush();
    expect(post.mock.calls.map((c) => c[0])).toEqual(['/secure/history/put-title']);
    expect(store.queue.find((q) => q.kind === 'progress')?.status).toBe('pending');
  });

  it('queues a film\'s progress exactly as the site reports a movie video', () => {
    expect(svc.report({ episodeId: '42', time: 600, duration: 5400.4 })).toBe(true);
    expect(store.progress.get('42')?.position).toBe(600);
    const progress = store.queue.filter((q) => q.kind === 'progress');
    expect(progress).toHaveLength(1);
    expect(JSON.parse(progress[0].payload)).toEqual({ titleId: 42, seasonNumber: null, episodeNumber: null, time: 600000, duration: 5400 });
    // Site rule: the first minute and ≥ 95 % are reported as 0.
    svc.report({ episodeId: '42', time: 30, duration: 5400 });
    expect(JSON.parse(store.queue.filter((q) => q.kind === 'progress')[0].payload).time).toBe(0);
    expect(store.queue.filter((q) => q.kind === 'put_title')).toHaveLength(0);
  });

  it('queues a film\'s put-title once (single MAL attempt) and flushes it first', async () => {
    store.info.set('42', { animeTitle: 'Film', posterUrl: 'https://f' });
    svc.report({ episodeId: '42', time: 5200, duration: 5400 });
    svc.report({ episodeId: '42', time: 5390, duration: 5400 });
    svc.report({ episodeId: '42', time: 100, duration: 5400 });
    svc.report({ episodeId: '42', time: 5300, duration: 5400 });
    const puts = store.queue.filter((q) => q.kind === 'put_title');
    expect(puts).toHaveLength(1);
    expect(JSON.parse(puts[0].payload)).toMatchObject({
      id: 42, name: 'Film', poster: 'https://f', season: null, seasons: null,
      videos: [{ title_id: 42, season_num: null, episode_num: null }],
    });
    expect(JSON.parse(store.queue.filter((q) => q.kind === 'progress')[0].payload).time).toBe(0);
    expect(await svc.flush()).toBe(2);
    expect(post.mock.calls.map((c) => c[0])).toEqual(['/secure/history/put-title', '/secure/history/report-current-time']);
    post.mockClear();
    expect(await svc.flush()).toBe(0);
    expect(post).not.toHaveBeenCalled();
  });

  it('does not queue a film without an account or with record_history off', () => {
    store.account = { userId: '7', recordHistory: false };
    svc.report({ episodeId: '42', time: 5390, duration: 5400 });
    expect(store.queue).toHaveLength(0);
    expect(store.progress.get('42')?.watched).toBe(true);
  });

  it('keeps items pending while offline and retries network failures later', async () => {
    svc.report({ episodeId: '42_1_3', time: 1430, duration: 1440 });
    online = false;
    expect(await svc.flush()).toBe(0);
    online = true;
    post.mockResolvedValue({ kind: 'network' });
    await svc.flush();
    const put = store.queue.find((q) => q.kind === 'put_title');
    expect(put?.status).toBe('pending');
    expect(put?.attempts).toBe(1);
    expect(put?.nextAttemptAt).toBeGreaterThan(now);
  });

  it('drops validation rejects instead of retrying them', async () => {
    svc.report({ episodeId: '42_1_3', time: 100, duration: 1440 });
    post.mockResolvedValue({ kind: 'http', status: 422 });
    await svc.flush();
    expect(store.queue[0].status).toBe('failed');
  });

  it('treats a put-title interrupted mid-send as sent (no second MAL attempt)', () => {
    svc.report({ episodeId: '42_1_3', time: 1430, duration: 1440 });
    for (const q of store.queue) q.status = 'sending';
    new OfflineSyncService({ store, post, isOnline: () => online, now: () => now });
    expect(store.queue.find((q) => q.kind === 'put_title')?.status).toBe('done');
    expect(store.queue.find((q) => q.kind === 'progress')?.status).toBe('pending');
  });
});
