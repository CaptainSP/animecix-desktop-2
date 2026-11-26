import { describe, expect, it } from 'vitest';
import {
  clipRequestMessage,
  formatClock,
  initialRange,
  isValidClip,
  rangeFromParent,
} from '../../src/player-page/clip/clipRange';

describe('clip range', () => {
  it('accepts 3-60 s whole-second ranges inside the episode', () => {
    expect(isValidClip({ start: 751, end: 778 }, 1440)).toBe(true);
    expect(isValidClip({ start: 10, end: 12 })).toBe(false);
    expect(isValidClip({ start: 10, end: 71 })).toBe(false);
    expect(isValidClip({ start: 10, end: 70 })).toBe(true);
    expect(isValidClip({ start: -1, end: 5 })).toBe(false);
    expect(isValidClip({ start: 1.5, end: 10 })).toBe(false);
    expect(isValidClip({ start: 1420, end: 1450 }, 1440)).toBe(false);
  });

  it('opens on the 20 s before the playhead, forwards near the start', () => {
    expect(initialRange(100.6)).toEqual({ start: 81, end: 101 });
    expect(initialRange(1)).toEqual({ start: 0, end: 20 });
    expect(initialRange(1500, 1440)).toEqual({ start: 1420, end: 1440 });
  });

  it('validates ranges coming from the parent', () => {
    expect(rangeFromParent(751, 778, 1440)).toEqual({ start: 751, end: 778 });
    expect(rangeFromParent('a', 778)).toBeNull();
    expect(rangeFromParent(100, 300)).toBeNull();
  });

  it('builds the clipRequest message with integer seconds', () => {
    expect(clipRequestMessage({ start: 751, end: 778 }, 42)).toEqual({ start: 751, end: 778, captionId: 42, sources: [] });
    const sources = [
      { label: '720p', url: 'https://cdn.example.com/file/tau-video/a/720.mp4', size: 1 },
      { label: 'offline', url: 'animecix-offline://x/1.mp4' },
      { label: '1080p', url: 'http://cdn.example.com/file/tau-video/a/1080.mp4' },
    ];
    expect(clipRequestMessage({ start: 1, end: 5 }, null, sources).sources).toEqual([
      { label: '720p', url: 'https://cdn.example.com/file/tau-video/a/720.mp4' },
    ]);
    expect(clipRequestMessage({ start: 751, end: 778 }, null).captionId).toBeNull();
  });

  it('formats clock times', () => {
    expect(formatClock(751)).toBe('12:31');
    expect(formatClock(3725)).toBe('1:02:05');
  });
});
