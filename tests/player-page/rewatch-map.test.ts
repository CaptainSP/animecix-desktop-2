import { describe, expect, it } from 'vitest';
import {
  MAX_REWATCH_VALUES,
  buildRewatchPath,
  formatRewatchTime,
  peakLabel,
  rewatchSpan,
  sanitizeRewatchMap,
  type RewatchMap,
} from '../../src/player-page/features/rewatchMap';
import { buildFeatures } from '../../src/player-page/features/playerFeatures';

describe('sanitizeRewatchMap', () => {
  it('accepts a well-formed message', () => {
    const map = sanitizeRewatchMap({
      action: 'rewatchMap',
      videoId: 12,
      bucketSeconds: 5,
      duration: 1440,
      values: [0, 0.5, 1],
      peak: { t: 10, value: 1 },
    });
    expect(map).toEqual({ bucketSeconds: 5, duration: 1440, values: [0, 0.5, 1], peak: { t: 10, value: 1 } });
  });

  it('clears on empty, missing or all-zero values', () => {
    expect(sanitizeRewatchMap({ action: 'rewatchMap', values: [] })).toBeNull();
    expect(sanitizeRewatchMap({ action: 'rewatchMap' })).toBeNull();
    expect(sanitizeRewatchMap({ values: [0, 0, 0] })).toBeNull();
    expect(sanitizeRewatchMap(null)).toBeNull();
    expect(sanitizeRewatchMap('x')).toBeNull();
  });

  it('clamps out-of-range and drops non-finite values', () => {
    const map = sanitizeRewatchMap({ values: [-1, 2, NaN, Infinity, '0.5', 0.25] });
    expect(map?.values).toEqual([0, 1, 0, 0, 0, 0.25]);
  });

  it('caps the number of buckets', () => {
    const map = sanitizeRewatchMap({ values: new Array(MAX_REWATCH_VALUES + 100).fill(0.5) });
    expect(map?.values).toHaveLength(MAX_REWATCH_VALUES);
  });

  it('defaults a bad bucket size and duration', () => {
    const map = sanitizeRewatchMap({ values: [1], bucketSeconds: -3, duration: 'x' });
    expect(map?.bucketSeconds).toBe(5);
    expect(map?.duration).toBeNull();
  });

  it('validates the peak', () => {
    const base = { values: [0.5, 1], duration: 100 };
    expect(sanitizeRewatchMap({ ...base, peak: { t: -1, value: 1 } })?.peak).toBeNull();
    expect(sanitizeRewatchMap({ ...base, peak: { t: 500, value: 1 } })?.peak).toBeNull();
    expect(sanitizeRewatchMap({ ...base, peak: { t: NaN, value: 1 } })?.peak).toBeNull();
    expect(sanitizeRewatchMap({ ...base, peak: 'x' })?.peak).toBeNull();
    expect(sanitizeRewatchMap({ ...base, peak: { t: 7, value: 3 } })?.peak).toEqual({ t: 7, value: 1 });
  });
});

describe('rewatchSpan', () => {
  const map: RewatchMap = { bucketSeconds: 5, duration: null, values: [1, 1, 1], peak: null };
  it('prefers the player duration, then the message, then the buckets', () => {
    expect(rewatchSpan(map, 120)).toBe(120);
    expect(rewatchSpan({ ...map, duration: 90 }, NaN)).toBe(90);
    expect(rewatchSpan(map, 0)).toBe(15);
  });
});

describe('buildRewatchPath', () => {
  it('returns an empty path for unusable input', () => {
    expect(buildRewatchPath([], 5, 100, 200, 18)).toBe('');
    expect(buildRewatchPath([1], 5, 0, 200, 18)).toBe('');
    expect(buildRewatchPath([1], 5, 100, 0, 18)).toBe('');
  });

  it('draws a closed area within the box', () => {
    const path = buildRewatchPath([0, 1, 0.5, 0], 5, 20, 200, 18);
    expect(path.startsWith('M0 18')).toBe(true);
    expect(path.endsWith('L200 18 Z')).toBe(true);
    const numbers = (path.match(/-?\d+(\.\d+)?/g) ?? []).map(Number);
    expect(numbers.length).toBeGreaterThan(0);
    for (const n of numbers) {
      expect(n).toBeGreaterThanOrEqual(0);
      expect(n).toBeLessThanOrEqual(200);
    }
    // The tallest bucket reaches the top.
    expect(path).toContain('75 0');
  });

  it('drops buckets past the span', () => {
    const short = buildRewatchPath([0.5, 0.5, 1, 1], 5, 10, 100, 18);
    // Bucket centres 2.5 s and 7.5 s fit in 10 s; 12.5 s and 17.5 s do not.
    expect(short.match(/Q/g)).toHaveLength(1);
  });
});

describe('formatRewatchTime', () => {
  it('formats mm:ss and h:mm:ss', () => {
    expect(formatRewatchTime(754)).toBe('12:34');
    expect(formatRewatchTime(65.9)).toBe('01:05');
    expect(formatRewatchTime(3754)).toBe('1:02:34');
    expect(formatRewatchTime(-5)).toBe('00:00');
    expect(formatRewatchTime(NaN)).toBe('00:00');
  });

  it('builds the peak tooltip', () => {
    expect(peakLabel(754)).toBe('En çok tekrar izlenen an · 12:34');
  });
});

describe('features handshake', () => {
  it('advertises rewatchMap only online and not live', () => {
    expect(buildFeatures({ offline: false, live: false, clipSupported: false }).rewatchMap).toBe(true);
    expect(buildFeatures({ offline: true, live: false, clipSupported: true }).rewatchMap).toBe(false);
    expect(buildFeatures({ offline: false, live: true, clipSupported: true }).rewatchMap).toBe(false);
  });
});
