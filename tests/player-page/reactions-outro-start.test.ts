import { describe, expect, it } from 'vitest';
import { endingStart } from '../../src/player-page/features/skipSegments';
import { sanitizeReactionsState, isTimelineReaction } from '../../src/player-page/features/timelineReactions';
import { sanitizeOutroCard } from '../../src/player-page/features/outroCard';
import { buildFeatures } from '../../src/player-page/features/playerFeatures';

describe('endingStart', () => {
  it('uses the outro marker', () => {
    expect(endingStart({ intro: { from: 90, to: 180 }, outro: { from: 1320.6, to: 1410 } }, 1440)).toBe(1320);
  });

  it('treats a late intro as the ending', () => {
    expect(endingStart({ intro: { from: 1300, to: 1390 } }, 1440)).toBe(1300);
  });

  it('ignores an early outro (really the opening), implausible ones and unknown duration', () => {
    expect(endingStart({ outro: { from: 60, to: 150 } }, 1440)).toBeNull();
    expect(endingStart({ outro: { from: 900, to: 1400 } }, 1440)).toBeNull();
    expect(endingStart({ outro: { from: 1320, to: 1410 } }, 0)).toBeNull();
    expect(endingStart(null, 1440)).toBeNull();
  });

  it('picks the earliest ending segment', () => {
    expect(endingStart({ intro: { from: 1250, to: 1300 }, outro: { from: 1320, to: 1410 } }, 1440)).toBe(1250);
  });
});

describe('sanitizeReactionsState', () => {
  it('hides on anything but visible:true', () => {
    expect(sanitizeReactionsState(null)).toBeNull();
    expect(sanitizeReactionsState({ visible: false, signedIn: true })).toBeNull();
    expect(sanitizeReactionsState({ visible: 'yes' })).toBeNull();
  });

  it('keeps a valid here line and drops a malformed one', () => {
    expect(sanitizeReactionsState({ visible: true, signedIn: true, here: { count: 12.7, reaction: 'fire' } })).toEqual({
      signedIn: true,
      here: { count: 12, reaction: 'fire' },
    });
    expect(sanitizeReactionsState({ visible: true, here: { count: 5, reaction: '🔥' } })).toEqual({ signedIn: false, here: null });
    expect(sanitizeReactionsState({ visible: true, signedIn: true, here: { count: 0, reaction: 'cry' } })?.here).toBeNull();
  });

  it('knows the five reaction ids', () => {
    expect(['laugh', 'cry', 'shock', 'fire', 'skull'].every(isTimelineReaction)).toBe(true);
    expect(isTimelineReaction('great')).toBe(false);
  });
});

describe('outro card images', () => {
  it('accepts http(s) images only, and only for the next-episode variant', () => {
    const card = sanitizeOutroCard({
      visible: true, nextLabel: '13. Bölüm', seconds: 10,
      image: 'https://cdn.example/still.jpg', fallbackImage: 'javascript:alert(1)',
    });
    expect(card?.image).toBe('https://cdn.example/still.jpg');
    expect(card?.fallbackImage).toBeNull();
    expect(sanitizeOutroCard({ visible: true, slotLabel: 'Perşembe', image: 'https://cdn.example/a.jpg' })?.image).toBeNull();
  });
});

describe('features', () => {
  it('announces outroStart and timelineReactions online only', () => {
    expect(buildFeatures({ offline: false, live: false, clipSupported: false })).toMatchObject({ outroStart: true, timelineReactions: true });
    expect(buildFeatures({ offline: true, live: false, clipSupported: true })).toMatchObject({ outroStart: false, timelineReactions: false });
    expect(buildFeatures({ offline: false, live: true, clipSupported: true })).toMatchObject({ outroStart: false, timelineReactions: false });
  });
});
