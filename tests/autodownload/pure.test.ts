import { describe, it, expect } from 'vitest';
import { episodeIdFor, parseEpisodeId, parseEpisodeLink } from '../../src/autodownload/episode-link';
import { normaliseQualityPref, pickQuality } from '../../src/autodownload/quality';
import {
  MAX_ATTEMPTS,
  TRANSLATOR_PATIENCE_SEC,
  WATCHED_DELETE_GRACE_SEC,
  acceptTranslator,
  FALLBACK_EPISODE_BYTES,
  planDiskSpace,
  retryDelaySec,
} from '../../src/autodownload/policy';
import { parseVideosResponse } from '../../src/autodownload/site-api';
import type { DiskEpisode } from '../../src/autodownload/autodownload.types';

describe('parseEpisodeLink', () => {
  it('parses the notifyEpisode link', () => {
    expect(parseEpisodeLink('https://animecix.tv/titles/123/season/2/episode/7')).toEqual({ titleId: '123', season: 2, episode: 7 });
  });
  it('rejects non-episode and malformed links', () => {
    expect(parseEpisodeLink('https://animecix.tv/titles/123')).toBeNull();
    expect(parseEpisodeLink('https://animecix.tv/threads/5')).toBeNull();
    expect(parseEpisodeLink('https://animecix.tv/titles/abc/season/1/episode/1')).toBeNull();
    expect(parseEpisodeLink('https://animecix.tv/titles/1/season/1/episode/0')).toBeNull();
    expect(parseEpisodeLink(null)).toBeNull();
    expect(parseEpisodeLink('not a url')).toBeNull();
  });
  it('round-trips the episode id format', () => {
    const ref = { titleId: '55', season: 1, episode: 12.5 };
    expect(episodeIdFor(ref)).toBe('55_1_12.5');
    expect(parseEpisodeId('55_1_12.5')).toEqual(ref);
    expect(parseEpisodeId('55')).toBeNull();
    expect(parseEpisodeId('../etc_1_1')).toBeNull();
  });
});

describe('pickQuality', () => {
  const opts = [
    { label: '720p', url: 'https://cdn/a720.mp4' },
    { label: '1080p', url: 'https://cdn/a1080.mp4' },
    { label: '360p', url: 'https://cdn/a360.mp4' },
  ];
  it('best = highest available', () => {
    expect(pickQuality(opts, 'best')?.label).toBe('1080p');
  });
  it('cap picks highest at or below the cap, from what exists', () => {
    expect(pickQuality(opts, '720')?.label).toBe('720p');
    expect(pickQuality(opts, '480')?.label).toBe('360p');
  });
  it('falls back to the lowest when everything is above the cap', () => {
    expect(pickQuality([{ label: '1080p', url: 'https://x' }, { label: '720p', url: 'https://y' }], '480')?.label).toBe('720p');
  });
  it('ignores non-https sources and returns null when none remain', () => {
    expect(pickQuality([{ label: '1080p', url: 'http://x' }], 'best')).toBeNull();
    expect(pickQuality([], 'best')).toBeNull();
  });
  it('prefers original rows over AI-upscaled ones', () => {
    const opts = [
      { label: '1080p', url: 'https://a' },
      { label: '2160p', url: 'https://b', upscaled: true },
    ];
    expect(pickQuality(opts, 'best')?.label).toBe('1080p');
    expect(pickQuality([{ label: '2160p', url: 'https://b', upscaled: true }], 'best')?.label).toBe('2160p');
  });
  it('normalises preference input', () => {
    expect(normaliseQualityPref('720')).toBe('720');
    expect(normaliseQualityPref('garbage')).toBe('best');
    expect(normaliseQualityPref(undefined)).toBe('best');
    expect(normaliseQualityPref(99999)).toBe('best');
  });
});

describe('policy', () => {
  it('backs off and caps', () => {
    expect(retryDelaySec(1)).toBe(5 * 60);
    expect(retryDelaySec(2)).toBeGreaterThan(retryDelaySec(1));
    expect(retryDelaySec(MAX_ATTEMPTS)).toBe(retryDelaySec(100));
  });
  it('waits for the preferred translator, then gives in', () => {
    expect(acceptTranslator('', 'Any', 0)).toBe(true);
    expect(acceptTranslator('AnimeciX  Fansub', 'animecix fansub', 0)).toBe(true);
    expect(acceptTranslator('A', 'B', 60)).toBe(false);
    expect(acceptTranslator('A', 'B', TRANSLATOR_PATIENCE_SEC)).toBe(true);
  });

  const ep = (id: string, size: number, extra: Partial<DiskEpisode> = {}): DiskEpisode => ({
    episodeId: id, sizeBytes: size, autoDownloaded: true, watched: true, watchedAt: 0, createdAt: 0, ...extra,
  });
  const now = WATCHED_DELETE_GRACE_SEC + 10;

  it('fits without deleting anything', () => {
    expect(planDiskSpace([ep('a', 10)], 20, 100, true, now)).toEqual({ remove: [], fits: true });
  });
  it('never deletes when the setting is off', () => {
    expect(planDiskSpace([ep('a', 90)], 20, 100, false, now)).toEqual({ remove: [], fits: false });
  });
  it('deletes only auto + watched + idle episodes, oldest watch first', () => {
    const plan = planDiskSpace([
      ep('manual', 50, { autoDownloaded: false }),
      ep('unwatched', 10, { watched: false }),
      ep('recent', 10, { watchedAt: now }),
      ep('old', 20, { watchedAt: 1 }),
      ep('older', 5, { watchedAt: 0 }),
    ], 30, 100, true, now);
    expect(plan.remove).toEqual(['older', 'old']);
    expect(plan.fits).toBe(true);
  });
  it('counts queued/running downloads (size 0) and a sizeless incoming one at the average', () => {
    // 19.9 of 20 used; two downloads in flight and the new one have no size yet.
    const eps = [ep('done', 199, { watched: false }), ep('q1', 0, { watched: false }), ep('q2', 0, { watched: false })];
    expect(planDiskSpace(eps, 0, 200, true, now).fits).toBe(false);
    expect(planDiskSpace([], 0, FALLBACK_EPISODE_BYTES - 1, true, now).fits).toBe(false);
    expect(planDiskSpace([], 0, FALLBACK_EPISODE_BYTES, true, now).fits).toBe(true);
  });
  it('reports not fitting when only protected episodes remain', () => {
    expect(planDiskSpace([ep('manual', 95, { autoDownloaded: false })], 20, 100, true, now).fits).toBe(false);
  });
});

describe('parseVideosResponse', () => {
  it('maps the batch-download response', () => {
    const r = parseVideosResponse({
      title: { name: 'Show', poster: 'https://p' },
      data: [{
        episodeId: '1_1_2', season: 1, episode: 2, downloadTitle: 'Show S1 B2', translator: 'TR',
        urls: [{ label: '720p', url: 'https://v' }], subs: [{ language: 'tr', url: 'https://s' }, { language: 'x', url: 'http://bad' }],
      }],
      missing: [],
    });
    expect(r.kind).toBe('ok');
    if (r.kind === 'ok') {
      expect(r.video.titleName).toBe('Show');
      expect(r.video.subs).toEqual([{ language: 'tr', url: 'https://s' }]);
    }
  });
  it('reports missing reasons for retry', () => {
    expect(parseVideosResponse({ data: [], missing: [{ reason: 'no_source' }] })).toEqual({ kind: 'missing', reason: 'no_source' });
    expect(parseVideosResponse(null)).toEqual({ kind: 'missing', reason: 'no_video' });
    expect(parseVideosResponse({ data: [{ urls: [] }] })).toEqual({ kind: 'missing', reason: 'no_source' });
  });
});
