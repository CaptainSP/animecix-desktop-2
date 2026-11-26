import { beforeEach, describe, expect, it } from 'vitest';
import {
  AUTO_SKIP_STORAGE_KEY,
  blockedRanges,
  buildChapterCues,
  findActiveSong,
  findActiveSegment,
  isPlausibleSegment,
  listSegments,
  readAutoSkip,
  shouldAutoSkip,
  skipLabel,
  writeAutoSkip,
} from '../../src/player-page/features/skipSegments';
import { buildFeatures } from '../../src/player-page/features/playerFeatures';

const store = new Map<string, string>();

beforeEach(() => {
  store.clear();
  (globalThis as Record<string, unknown>).localStorage = {
    getItem: (key: string): string | null => store.get(key) ?? null,
    setItem: (key: string, value: string): void => void store.set(key, value),
    removeItem: (key: string): void => void store.delete(key),
  };
});

const META = {
  intro: { from: 90, to: 180, count: 10 },
  outro: { from: 1300, to: 1390, count: 10 },
  recap: { from: 0, to: 40 },
  music: { title: 'OP', artist: 'X' },
  outro_music: { title: 'ED', artist: 'Y' },
};

describe('skip labels', () => {
  it('labels known kinds and falls back for unknown ones', () => {
    expect(skipLabel('intro')).toBe('Openingi Atla');
    expect(skipLabel('outro')).toBe('Endingi Atla');
    expect(skipLabel('recap')).toBe('Özeti Atla');
    expect(skipLabel('preview')).toBe('Bu Kısmı Atla');
  });

  it('never treats song data as a segment', () => {
    expect(listSegments(META).map((s) => s.key).sort()).toEqual(['intro', 'outro', 'recap']);
  });

  it('finds the active segment with its label', () => {
    expect(findActiveSegment(META, 100)?.label).toBe('Openingi Atla');
    expect(findActiveSegment(META, 1350)?.kind).toBe('ending');
    expect(findActiveSegment(META, 500)).toBeNull();
    expect(findActiveSegment(null, 100)).toBeNull();
  });

  it('ignores a meta answer without markers', () => {
    expect(listSegments({ success: false })).toEqual([]);
    expect(listSegments({ intro: { from: 0, to: 0, count: 0 } })).toEqual([]);
  });
});

describe('chapter cues', () => {
  it('covers the whole timeline in order', () => {
    const cues = buildChapterCues(META, 1440);
    expect(cues.map((c) => c.text)).toEqual(['Özet', 'Bölüm', 'Opening', 'Bölüm', 'Ending', 'Bölüm']);
    expect(cues[0].startTime).toBe(0);
    expect(cues[cues.length - 1].endTime).toBe(1440);
    for (let i = 1; i < cues.length; i++) {
      expect(cues[i].startTime).toBe(cues[i - 1].endTime);
    }
  });

  it('is empty without duration or markers', () => {
    expect(buildChapterCues(META, 0)).toEqual([]);
    expect(buildChapterCues({}, 1440)).toEqual([]);
  });

  it('drops implausible segments', () => {
    expect(buildChapterCues({ intro: { from: 0, to: 900 } }, 1440)).toEqual([]);
  });

  it('blocks OP/ED/recap ranges for moment comments', () => {
    expect(blockedRanges(META)).toHaveLength(3);
  });
});

describe('auto-skip', () => {
  const base = {
    enabled: true,
    trusted: true,
    kind: 'opening' as const,
    episodeNumber: '3',
    segment: { from: 90, to: 180 },
    duration: 1440,
  };

  it('skips openings from the second episode on', () => {
    expect(shouldAutoSkip(base)).toBe(true);
    expect(shouldAutoSkip({ ...base, episodeNumber: '1' })).toBe(false);
    expect(shouldAutoSkip({ ...base, episodeNumber: 0 })).toBe(false);
  });

  it('needs the preference, a signed answer and an opening', () => {
    expect(shouldAutoSkip({ ...base, enabled: false })).toBe(false);
    expect(shouldAutoSkip({ ...base, trusted: false })).toBe(false);
    expect(shouldAutoSkip({ ...base, kind: 'ending' })).toBe(false);
    expect(shouldAutoSkip({ ...base, kind: null })).toBe(false);
  });

  it('refuses implausible markers', () => {
    expect(isPlausibleSegment({ from: 1200, to: 1500 }, 1300)).toBe(false);
    expect(shouldAutoSkip({ ...base, segment: { from: 0, to: 600 } })).toBe(false);
  });

  it('stores the preference per series', () => {
    expect(readAutoSkip('12')).toBe(false);
    writeAutoSkip('12', true);
    expect(readAutoSkip('12')).toBe(true);
    expect(readAutoSkip('13')).toBe(false);
    writeAutoSkip('12', false);
    expect(readAutoSkip('12')).toBe(false);
    store.set(AUTO_SKIP_STORAGE_KEY, '{broken');
    expect(readAutoSkip('12')).toBe(false);
  });
});

describe('features handshake', () => {
  it('turns off capture/seek/moments offline and in live mode', () => {
    const online = buildFeatures({ offline: false, live: false, clipSupported: true });
    expect(online).toMatchObject({ sceneCapture: true, seekBatch: true, momentComments: true, clip: true });
    const offline = buildFeatures({ offline: true, live: false, clipSupported: true });
    expect(offline).toMatchObject({ sceneCapture: false, seekBatch: false, momentComments: false, clip: false });
    const live = buildFeatures({ offline: false, live: true, clipSupported: false });
    expect(live).toMatchObject({ sceneCapture: false, chapters: true, smartSkip: true, clip: false });
  });
});

describe('in-episode songs', () => {
  const meta = {
    ...META,
    songs: [
      { start: 600, end: 690, music: { title: 'Insert', artist: 'Z' } },
      { start: 700, end: 650, music: { title: 'Bad', artist: 'Z' } },
    ],
  };

  it('finds the song playing now', () => {
    expect(findActiveSong(meta, 620)?.title).toBe('Insert');
    expect(findActiveSong(meta, 690)).toBeNull();
    expect(findActiveSong(META, 620)).toBeNull();
  });

  it('never becomes a skip segment', () => {
    expect(findActiveSegment(meta, 620)).toBeNull();
  });
});

describe('segment kind by position', () => {
  it('treats a late "intro" as the ending', () => {
    const active = findActiveSegment({ intro: { from: 1300, to: 1390 } }, 1350, 1440);
    expect(active?.kind).toBe('ending');
    expect(active?.label).toBe('Endingi Atla');
  });

  it('keeps an early intro as opening and fixes an early outro', () => {
    expect(findActiveSegment({ intro: { from: 60, to: 150 } }, 100, 1440)?.kind).toBe('opening');
    expect(findActiveSegment({ outro: { from: 60, to: 150 } }, 100, 1440)?.kind).toBe('opening');
  });

  it('falls back to the key when the duration is unknown', () => {
    expect(findActiveSegment({ intro: { from: 1300, to: 1390 } }, 1350)?.kind).toBe('opening');
  });
});
