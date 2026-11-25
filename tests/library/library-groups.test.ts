import { describe, it, expect } from 'vitest';
import { buildLibraryGroups, watchState, type LibraryRow } from '../../src/library/library-groups';

function row(episodeId: string, over: Partial<LibraryRow> = {}): LibraryRow {
  const [, season = '1', episode = '1'] = episodeId.split('_');
  return {
    episodeId, animeTitle: 'Show', seasonNumber: season, episodeNumber: episode, translator: '',
    source: 'download', sizeBytes: 10, createdAt: 1, posterPath: '', position: 0, duration: 0,
    watched: false, watchedAt: 0, autoDownloaded: false, ...over,
  };
}

describe('watchState', () => {
  it('classifies episodes', () => {
    expect(watchState({ position: 0, watched: false })).toBe('unwatched');
    expect(watchState({ position: 120, watched: false })).toBe('in_progress');
    expect(watchState({ position: 5, watched: true })).toBe('watched');
  });
});

describe('buildLibraryGroups', () => {
  it('groups by title_id even when the stored title differs', () => {
    const groups = buildLibraryGroups([
      row('9_1_1', { animeTitle: 'Old Name', createdAt: 1 }),
      row('9_1_2', { animeTitle: 'New Name', createdAt: 5 }),
      row('10_1_1', { animeTitle: 'Other' }),
    ]);
    expect(groups).toHaveLength(2);
    const g9 = groups.find((g) => g.titleId === '9');
    expect(g9?.episodeCount).toBe(2);
    expect(g9?.animeTitle).toBe('New Name');
  });

  it('keeps legacy ids grouped by name', () => {
    const groups = buildLibraryGroups([row('legacy-a', { animeTitle: 'X' }), row('legacy-b', { animeTitle: 'X' })]);
    expect(groups).toHaveLength(1);
    expect(groups[0].key).toBe('name:X');
    expect(groups[0].titleId).toBeNull();
  });

  it('sorts episodes numerically and picks the next after the last watched', () => {
    const [g] = buildLibraryGroups([
      row('9_1_10'),
      row('9_1_2', { watched: true, watchedAt: 3 }),
      row('9_1_1', { watched: true, watchedAt: 2 }),
      row('9_1_3'),
    ]);
    expect(g.episodes.map((e) => e.episodeNumber)).toEqual(['1', '2', '3', '10']);
    expect(g.nextEpisodeId).toBe('9_1_3');
    expect(g.nextIsResume).toBe(false);
    expect(g.watchedCount).toBe(2);
  });

  it('prefers resuming the most recent in-progress episode', () => {
    const [g] = buildLibraryGroups([
      row('9_1_1', { position: 300, duration: 1400, watchedAt: 10 }),
      row('9_1_2', { position: 600, duration: 1400, watchedAt: 20 }),
    ]);
    expect(g.nextEpisodeId).toBe('9_1_2');
    expect(g.nextIsResume).toBe(true);
    expect(g.episodes[1].progress).toBeCloseTo(600 / 1400);
  });

  it('has no next episode when everything is watched, and flags auto-download titles', () => {
    const [g] = buildLibraryGroups([row('9_1_1', { watched: true })], new Set(['9']));
    expect(g.nextEpisodeId).toBeNull();
    expect(g.autoDownload).toBe(true);
  });

  it('orders groups by most recent activity', () => {
    const groups = buildLibraryGroups([
      row('1_1_1', { animeTitle: 'A', createdAt: 1 }),
      row('2_1_1', { animeTitle: 'B', createdAt: 1, watchedAt: 100 }),
    ]);
    expect(groups.map((g) => g.titleId)).toEqual(['2', '1']);
  });
});
