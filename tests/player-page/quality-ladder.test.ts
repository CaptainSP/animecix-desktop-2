import { describe, expect, it } from 'vitest';
import {
  autoFallback,
  filterSupportedRows,
  hasAv1Rows,
  manualOnlyHeights,
  qualityLabel,
  rowCodec,
  rowHeight,
  upscaledHeights,
} from '../../src/player-page/features/qualityLadder';
import { buildQualityOptions } from '../../src/player-page/components/QualityMenu';

const row = (label: string, extra: Record<string, unknown> = {}) => ({ label, url: `https://cdn/${label}.mp4`, size: 1, ...extra });

const LADDER = [
  row('480p'),
  row('720p'),
  row('1080p'),
  row('2160p', { codec: 'av1', upscaled: true }),
];

describe('quality ladder (upscale rows)', () => {
  it('reads heights and codecs; rows without codec are H.264', () => {
    expect(rowHeight('1080p')).toBe(1080);
    expect(rowCodec(row('720p'))).toBe('h264');
    expect(rowCodec(row('2160p', { codec: 'AV1' }))).toBe('av1');
    expect(hasAv1Rows(LADDER)).toBe(true);
    expect(hasAv1Rows([row('720p')])).toBe(false);
  });

  it('lists AV1 rows only when hardware decoding is confirmed', () => {
    expect(filterSupportedRows(LADDER, true).map((r) => r.label)).toEqual(['480p', '720p', '1080p', '2160p']);
    expect(filterSupportedRows(LADDER, false).map((r) => r.label)).toEqual(['480p', '720p', '1080p']);
    expect(filterSupportedRows(LADDER, null).map((r) => r.label)).toEqual(['480p', '720p', '1080p']);
  });

  it('upscaled 2160p is manual-only, an upscaled 1080p is not', () => {
    const ladder = [row('720p'), row('1080p', { upscaled: true })];
    expect([...manualOnlyHeights(LADDER)]).toEqual([2160]);
    expect([...manualOnlyHeights(ladder)]).toEqual([]);
    expect([...upscaledHeights(ladder)]).toEqual([1080]);
  });

  it('auto falls back to the highest non-manual quality', () => {
    const qualities = [{ height: 480 }, { height: 1080 }, { height: 2160 }];
    expect(autoFallback(qualities, new Set([2160]))).toEqual({ height: 1080 });
    expect(autoFallback([{ height: 2160 }], new Set([2160]))).toBeNull();
  });

  it('tags upscaled rows in the quality menu', () => {
    expect(qualityLabel(2160, new Set([2160]))).toBe('2160p (AI)');
    expect(qualityLabel(1080, new Set([2160]))).toBe('1080p');
    const options = buildQualityOptions([{ height: 1080 }, { height: 2160 }], 'Otomatik', new Set([2160]));
    expect(options.map((o) => o.label)).toEqual(['Otomatik', '2160p (AI)', '1080p']);
  });
});
