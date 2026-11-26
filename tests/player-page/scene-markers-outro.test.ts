/**
 * UX-ROADMAP step 12 phase 2 (seek-bar scene markers) and step 8 phase 2
 * (in-player outro card). Shared logic from src/player-page/features/, which
 * is byte-identical with tau-website/src/components/features/.
 */
import { describe, expect, it } from 'vitest';
import {
  MAX_SCENE_MARKERS,
  placeSceneMarkers,
  sanitizeSceneMarkers,
  sceneMarkerLabel,
} from '../../src/player-page/features/sceneMarkers';
import { sanitizeOutroCard } from '../../src/player-page/features/outroCard';
import { buildFeatures } from '../../src/player-page/features/playerFeatures';

describe('sanitizeSceneMarkers', () => {
  it('keeps finite, non-negative times with at least one comment, sorted', () => {
    expect(
      sanitizeSceneMarkers([
        { t: 300, count: 2 },
        { t: 15, count: 12.7 },
        { t: -1, count: 3 },
        { t: 40, count: 0 },
        { t: 'x', count: 3 },
        null,
        'oops',
      ])
    ).toEqual([
      { t: 15, count: 12 },
      { t: 300, count: 2 },
    ]);
  });

  it('treats anything but an array as "clear" and caps the length', () => {
    expect(sanitizeSceneMarkers(undefined)).toEqual([]);
    expect(sanitizeSceneMarkers({ t: 1, count: 1 })).toEqual([]);
    const many = Array.from({ length: MAX_SCENE_MARKERS + 50 }, (_, i) => ({ t: i, count: 1 }));
    expect(sanitizeSceneMarkers(many)).toHaveLength(MAX_SCENE_MARKERS);
  });
});

describe('placeSceneMarkers', () => {
  it('maps time to px and weights by the busiest marker', () => {
    const placed = placeSceneMarkers(
      [
        { t: 0, count: 1 },
        { t: 600, count: 4 },
      ],
      1200,
      800
    );
    expect(placed).toEqual([
      { t: 0, count: 1, x: 0, weight: 0.25 },
      { t: 600, count: 4, x: 400, weight: 1 },
    ]);
  });

  it('drops markers past the end and merges ones closer than the gap', () => {
    const placed = placeSceneMarkers(
      [
        { t: 100, count: 2 },
        { t: 105, count: 5 },
        { t: 2000, count: 9 },
      ],
      1400,
      700
    );
    // 5 s on a 700 px / 1400 s slider = 2.5 px apart → one marker at the busier time.
    expect(placed).toHaveLength(1);
    expect(placed[0]).toMatchObject({ t: 105, count: 7, weight: 1 });
  });

  it('draws nothing without a duration or width', () => {
    expect(placeSceneMarkers([{ t: 1, count: 1 }], 0, 500)).toEqual([]);
    expect(placeSceneMarkers([{ t: 1, count: 1 }], 100, 0)).toEqual([]);
  });

  it('labels the hover tooltip in Turkish', () => {
    expect(sceneMarkerLabel(12)).toBe('12 yorum');
  });
});

describe('sanitizeOutroCard', () => {
  it('accepts the next-episode variant and clamps the countdown', () => {
    expect(
      sanitizeOutroCard({ visible: true, nextLabel: ' 5. Bölüm ', nextName: 'Yolculuk', slotLabel: 'x', seconds: 99 })
    ).toEqual({ nextLabel: '5. Bölüm', nextName: 'Yolculuk', slotLabel: null, seconds: 30, image: null, fallbackImage: null });
  });

  it('accepts the caught-up variant without a countdown', () => {
    expect(sanitizeOutroCard({ visible: true, nextLabel: null, slotLabel: 'Perşembe ~21:30', seconds: 10 })).toEqual({
      nextLabel: null,
      nextName: null,
      slotLabel: 'Perşembe ~21:30',
      seconds: 0,
      image: null,
      fallbackImage: null,
    });
  });

  it('hides unless visible is exactly true; a bare caught-up card reads "yakında"', () => {
    expect(sanitizeOutroCard({ visible: false, nextLabel: '2. Bölüm' })).toBeNull();
    expect(sanitizeOutroCard({ visible: true })).toMatchObject({ nextLabel: null, slotLabel: null, seconds: 0 });
    expect(sanitizeOutroCard({ visible: 'yes', nextLabel: '2. Bölüm' })).toBeNull();
    expect(sanitizeOutroCard(null)).toBeNull();
  });
});

describe('features handshake (H2)', () => {
  it('advertises scene markers and the outro card online only', () => {
    expect(buildFeatures({ offline: false, live: false, clipSupported: true })).toMatchObject({
      sceneMarkers: true,
      outroCard: true,
    });
    expect(buildFeatures({ offline: true, live: false, clipSupported: true })).toMatchObject({
      sceneMarkers: false,
      outroCard: false,
    });
    expect(buildFeatures({ offline: false, live: true, clipSupported: false })).toMatchObject({
      sceneMarkers: false,
      outroCard: false,
    });
  });
});
