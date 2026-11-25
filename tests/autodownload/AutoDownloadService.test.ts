import { describe, it, expect, vi, beforeEach } from 'vitest';
import { AutoDownloadService } from '../../src/autodownload/AutoDownloadService';
import { MAX_ATTEMPTS, TRANSLATOR_PATIENCE_SEC, WATCHED_DELETE_GRACE_SEC } from '../../src/autodownload/policy';
import type { ResolveResult, ResolvedEpisode } from '../../src/autodownload/autodownload.types';
import { FakeStore } from './fake-store';

const LINK = 'https://animecix.tv/titles/42/season/1/episode/3';

function video(over: Partial<ResolvedEpisode> = {}): ResolvedEpisode {
  return {
    episodeId: '42_1_3', season: 1, episode: 3, downloadTitle: 'Show S1 B3', translator: 'Fav',
    urls: [{ label: '480p', url: 'https://cdn/480' }, { label: '1080p', url: 'https://cdn/1080' }],
    subs: [], titleName: 'Show', poster: '', ...over,
  };
}

describe('AutoDownloadService', () => {
  const job42 = () => {
    const job = store.jobs.get('42_1_3');
    if (!job) throw new Error('job missing');
    return job;
  };
  let store: FakeStore;
  let now: number;
  let resolve: ReturnType<typeof vi.fn<(...a: unknown[]) => Promise<ResolveResult>>>;
  let enqueue: ReturnType<typeof vi.fn>;
  let deleteEpisode: ReturnType<typeof vi.fn>;
  let svc: AutoDownloadService;

  beforeEach(() => {
    store = new FakeStore();
    // Room for sizeless episodes, which are estimated (FALLBACK_EPISODE_BYTES).
    store.settings = { maxBytes: 10 * 1024 ** 3, deleteWatched: false };
    now = 1_000_000;
    resolve = vi.fn(async () => ({ kind: 'ok', video: video() }) as ResolveResult);
    enqueue = vi.fn(async () => undefined);
    deleteEpisode = vi.fn(async () => undefined);
    svc = new AutoDownloadService({ store, resolve, enqueue, deleteEpisode, now: () => now });
    store.setAutoDownloadPref({ titleId: '42', enabled: true, translator: 'Fav', quality: '720', titleName: 'Show' });
  });

  it('ignores pushes for titles without the preference', () => {
    store.prefs.clear();
    expect(svc.handlePush(LINK)).toBeNull();
    expect(store.jobs.size).toBe(0);
  });

  it('ignores non-episode pushes and already-offline episodes', () => {
    expect(svc.handlePush('https://animecix.tv/messages')).toBeNull();
    store.offline.add('42_1_3');
    expect(svc.handlePush(LINK)).toBeNull();
  });

  it('dedupes repeated pushes (FCM replay) into one job', () => {
    expect(svc.handlePush(LINK)).toBe('42_1_3');
    expect(svc.handlePush(LINK)).toBeNull();
    expect(store.jobs.size).toBe(1);
  });

  it('enqueues the preferred translator at the best quality within the cap', async () => {
    store.insertAutoDownloadJob({ episodeId: '42_1_3', titleId: '42', season: 1, episode: 3, now });
    await svc.processDue();
    expect(resolve).toHaveBeenCalledWith('42', 1, 3, 'Fav');
    expect(enqueue).toHaveBeenCalledWith(expect.objectContaining({ episodeId: '42_1_3' }), 'https://cdn/480');
    expect(store.jobs.get('42_1_3')?.status).toBe('enqueued');
    expect(store.auto.has('42_1_3')).toBe(true);
  });

  it('retries with backoff while the video is not approved yet', async () => {
    resolve.mockResolvedValue({ kind: 'missing', reason: 'no_video' });
    store.insertAutoDownloadJob({ episodeId: '42_1_3', titleId: '42', season: 1, episode: 3, now });
    await svc.processDue();
    const job = store.jobs.get('42_1_3');
    expect(job?.status).toBe('pending');
    expect(job?.attempts).toBe(1);
    expect(job?.nextAttemptAt).toBeGreaterThan(now);
    expect(enqueue).not.toHaveBeenCalled();
    // Not due yet → not retried.
    await svc.processDue();
    expect(resolve).toHaveBeenCalledTimes(1);
  });

  it('waits for the preferred translator, then accepts another after the patience window', async () => {
    resolve.mockResolvedValue({ kind: 'ok', video: video({ translator: 'Other' }) });
    store.insertAutoDownloadJob({ episodeId: '42_1_3', titleId: '42', season: 1, episode: 3, now });
    expect(await svc.attempt(job42())).toBe('retry');
    expect(store.jobs.get('42_1_3')?.lastError).toBe('translator_pending');
    now += TRANSLATOR_PATIENCE_SEC;
    expect(await svc.attempt(job42())).toBe('enqueued');
  });

  it('falls back to the last downloaded translator when the pref has none', async () => {
    store.setAutoDownloadPref({ titleId: '42', enabled: true, translator: '', quality: 'best', titleName: '' });
    store.translators.set('42', 'Fav');
    store.insertAutoDownloadJob({ episodeId: '42_1_3', titleId: '42', season: 1, episode: 3, now });
    await svc.processDue();
    expect(resolve).toHaveBeenCalledWith('42', 1, 3, 'Fav');
    expect(enqueue).toHaveBeenCalledWith(expect.anything(), 'https://cdn/1080');
  });

  it('gives up after MAX_ATTEMPTS', async () => {
    resolve.mockResolvedValue({ kind: 'auth' });
    store.insertAutoDownloadJob({ episodeId: '42_1_3', titleId: '42', season: 1, episode: 3, now });
    store.updateAutoDownloadJob('42_1_3', { attempts: MAX_ATTEMPTS - 1 });
    expect(await svc.attempt(job42())).toBe('gave_up');
    expect(store.jobs.get('42_1_3')?.status).toBe('gave_up');
  });

  it('cancels jobs whose preference was switched off', async () => {
    store.insertAutoDownloadJob({ episodeId: '42_1_3', titleId: '42', season: 1, episode: 3, now });
    store.setAutoDownloadPref({ titleId: '42', enabled: false, translator: '', quality: 'best', titleName: '' });
    await svc.processDue();
    expect(store.jobs.get('42_1_3')?.status).toBe('cancelled');
    expect(resolve).not.toHaveBeenCalled();
  });

  it('waits (and notifies once) when the disk limit is reached', async () => {
    const notify = vi.fn();
    svc = new AutoDownloadService({ store, resolve, enqueue, deleteEpisode, notify, now: () => now });
    resolve.mockResolvedValue({ kind: 'ok', video: video({ urls: [{ label: '720p', url: 'https://v', size: 500 }] }) });
    store.settings = { maxBytes: 1000, deleteWatched: false };
    store.disk = [{ episodeId: 'm', sizeBytes: 800, autoDownloaded: false, watched: false, watchedAt: 0, createdAt: 0 }];
    store.insertAutoDownloadJob({ episodeId: '42_1_3', titleId: '42', season: 1, episode: 3, now });
    expect(await svc.attempt(job42())).toBe('retry');
    expect(await svc.attempt(job42())).toBe('retry');
    expect(notify).toHaveBeenCalledTimes(1);
    expect(enqueue).not.toHaveBeenCalled();
  });

  it('deletes watched auto downloads when "izlenenleri sil" is on', async () => {
    store.settings = { maxBytes: 1000, deleteWatched: true };
    store.disk = [
      { episodeId: 'old', sizeBytes: 10, autoDownloaded: true, watched: true, watchedAt: now - WATCHED_DELETE_GRACE_SEC, createdAt: 0 },
      { episodeId: 'playing', sizeBytes: 10, autoDownloaded: true, watched: true, watchedAt: now, createdAt: 0 },
      { episodeId: 'manual', sizeBytes: 10, autoDownloaded: false, watched: true, watchedAt: 0, createdAt: 0 },
    ];
    expect(await svc.cleanupWatched()).toEqual(['old']);
    expect(deleteEpisode).toHaveBeenCalledWith('old');
  });

  it('a throwing job does not stall the others', async () => {
    resolve.mockRejectedValueOnce(new Error('boom'));
    store.insertAutoDownloadJob({ episodeId: '42_1_3', titleId: '42', season: 1, episode: 3, now });
    store.insertAutoDownloadJob({ episodeId: '42_1_4', titleId: '42', season: 1, episode: 4, now });
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await svc.processDue();
    spy.mockRestore();
    expect(store.jobs.get('42_1_3')?.lastError).toBe('exception');
    expect(store.jobs.get('42_1_4')?.status).toBe('enqueued');
  });
});
