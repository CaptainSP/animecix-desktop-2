import { describe, expect, it } from 'vitest';
import {
  MIN_GAP_BETWEEN_CARDS_MS,
  MomentScheduler,
  QUIET_AFTER_SEEK_MS,
  groupMoments,
  safeAvatar,
  sanitizeMoments,
  type MomentComment,
} from '../../src/player-page/features/momentComments';
import { captureSize, nearestThumbnail } from '../../src/player-page/features/frameCapture';

function comment(id: number, t: number, likes = 3): MomentComment {
  return { id, t, text: 'yorum ' + id, userName: 'u' + id, likes };
}

function scheduler() {
  let now = 10_000_000;
  const s = new MomentScheduler(() => now);
  return {
    s,
    advance: (ms: number): void => {
      now += ms;
    },
  };
}

describe('sanitizeMoments', () => {
  it('drops malformed entries and trims text to the first line', () => {
    const items = sanitizeMoments([
      { id: 1, t: 10, text: '\nilk satır\nikinci', userName: 'a', likes: 4, avatar: 'javascript:alert(1)' },
      { id: 2, t: -1, text: 'x' },
      { id: null, t: 5, text: 'x' },
      { id: 3, t: 20, text: '' },
      { id: 4, t: 30, text: 'a'.repeat(300), likes: 'many' },
      'nope',
    ]);
    expect(items.map((i) => i.id)).toEqual([1, 4]);
    expect(items[0].text).toBe('ilk satır');
    expect(items[0].avatar).toBeNull();
    expect(items[1].text.length).toBe(120);
    expect(items[1].likes).toBe(0);
    expect(sanitizeMoments('x')).toEqual([]);
  });

  it('only allows http(s) avatars', () => {
    expect(safeAvatar('https://cdn.example/a.png')).toBe('https://cdn.example/a.png');
    expect(safeAvatar('data:image/png;base64,xx')).toBeNull();
  });
});

describe('groupMoments', () => {
  it('keeps the most liked per 30 s window and counts the rest', () => {
    const slots = groupMoments([comment(1, 61, 3), comment(2, 70, 9), comment(3, 85, 4), comment(4, 10)]);
    expect(slots.map((s) => [s.item.id, s.extra])).toEqual([
      [4, 0],
      [2, 2],
    ]);
  });
});

describe('MomentScheduler', () => {
  it('shows a card when playback reaches its second, once', () => {
    const { s } = scheduler();
    s.setItems([comment(1, 100)]);
    expect(s.next(99, [])).toBeNull();
    expect(s.next(100.5, [])?.item.id).toBe(1);
    expect(s.next(101, [])).toBeNull();
  });

  it('skips stale moments after a jump', () => {
    const { s } = scheduler();
    s.setItems([comment(1, 100)]);
    expect(s.next(140, [])).toBeNull();
  });

  it('shows at most one card per minute', () => {
    const { s, advance } = scheduler();
    s.setItems([comment(1, 100), comment(2, 140)]);
    expect(s.next(100, [])?.item.id).toBe(1);
    advance(40_000);
    expect(s.next(140, [])).toBeNull();
    advance(MIN_GAP_BETWEEN_CARDS_MS);
    s.setItems([comment(2, 140)]);
    expect(s.next(140, [])?.item.id).toBe(2);
  });

  it('stays quiet right after a seek', () => {
    const { s, advance } = scheduler();
    s.setItems([comment(1, 100)]);
    s.noteSeek();
    expect(s.next(100, [])).toBeNull();
    advance(QUIET_AFTER_SEEK_MS);
    expect(s.next(101, [])?.item.id).toBe(1);
  });

  it('never shows inside an opening/ending', () => {
    const { s } = scheduler();
    s.setItems([comment(1, 100)]);
    expect(s.next(100, [{ from: 90, to: 180 }])).toBeNull();
  });

  it('offers turning the feature off after the third ✕, once', () => {
    const { s } = scheduler();
    s.setItems([comment(1, 10), comment(2, 100), comment(3, 200)]);
    expect(s.dismiss(1, false)).toBe(false);
    expect(s.dismiss(2, false)).toBe(false);
    expect(s.dismiss(3, false)).toBe(true);
    expect(s.dismiss(3, true)).toBe(false);
  });

  it('does not show a dismissed comment again', () => {
    const { s } = scheduler();
    s.setItems([comment(1, 100)]);
    s.dismiss(1, true);
    expect(s.next(100, [])).toBeNull();
  });
});

describe('frame capture helpers', () => {
  it('scales down to 1280 px wide and never up', () => {
    expect(captureSize(1920, 1080)).toEqual({ width: 1280, height: 720 });
    expect(captureSize(854, 480)).toEqual({ width: 854, height: 480 });
    expect(captureSize(0, 0)).toBeNull();
  });

  it('picks the thumbnail covering the time', () => {
    const thumbs = [
      { startTime: 0, endTime: 10, url: 'a' },
      { startTime: 10, endTime: 20, url: 'b' },
      { startTime: 20, endTime: 30, url: 'c' },
    ];
    expect(nearestThumbnail(thumbs, 15)?.url).toBe('b');
    expect(nearestThumbnail(thumbs, 99)?.url).toBe('c');
    expect(nearestThumbnail([], 5)).toBeNull();
  });
});
