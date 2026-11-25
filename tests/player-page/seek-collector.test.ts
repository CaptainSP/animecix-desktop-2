import { describe, expect, it } from 'vitest';
import {
  MAX_EVENTS_PER_EPISODE,
  PROGRAMMATIC_WINDOW_MS,
  SEEK_SETTLE_MS,
  SeekCollector,
} from '../../src/player-page/features/seekCollector';

function setup() {
  let now = 1_000_000;
  const collector = new SeekCollector(() => now);
  return {
    collector,
    advance: (ms: number): void => {
      now += ms;
    },
  };
}

describe('SeekCollector', () => {
  it('records a deliberate seek once it settles', () => {
    const { collector, advance } = setup();
    collector.onSeek(100.4, 300.6);
    collector.flushSettled();
    expect(collector.drain()).toEqual([{ from: 100, to: 301 }]);
    // drain() forces the pending one; check settle timing separately
    collector.onSeek(10, 50);
    advance(SEEK_SETTLE_MS - 1);
    collector.flushSettled();
    advance(1);
    collector.flushSettled();
    expect(collector.drain()).toEqual([{ from: 10, to: 50 }]);
  });

  it('turns a scrub into one event from start to final position', () => {
    const { collector, advance } = setup();
    collector.onSeek(100, 120);
    advance(200);
    collector.onSeek(120, 200);
    advance(200);
    collector.onSeek(200, 180);
    advance(SEEK_SETTLE_MS);
    collector.flushSettled();
    expect(collector.drain()).toEqual([{ from: 100, to: 180 }]);
  });

  it('drops hops shorter than 3 seconds', () => {
    const { collector } = setup();
    collector.onSeek(100, 102);
    expect(collector.drain()).toEqual([]);
  });

  it('ignores programmatic seeks (resume, ?t=, skip button)', () => {
    const { collector, advance } = setup();
    collector.markProgrammatic();
    collector.onSeek(0, 600);
    expect(collector.drain()).toEqual([]);
    advance(PROGRAMMATIC_WINDOW_MS);
    collector.onSeek(600, 300);
    expect(collector.drain()).toEqual([{ from: 600, to: 300 }]);
  });

  it('a programmatic seek mid-scrub discards the scrub', () => {
    const { collector } = setup();
    collector.onSeek(100, 400);
    collector.markProgrammatic();
    expect(collector.drain()).toEqual([]);
  });

  it('caps events per episode and resets on a new one', () => {
    const { collector } = setup();
    for (let i = 0; i < MAX_EVENTS_PER_EPISODE + 5; i++) {
      collector.onSeek(0, 10 + i);
      collector.flushSettled(true);
    }
    expect(collector.drain()).toHaveLength(MAX_EVENTS_PER_EPISODE);
    collector.onSeek(0, 50);
    expect(collector.drain()).toEqual([]);
    collector.reset();
    collector.onSeek(0, 50);
    expect(collector.drain()).toEqual([{ from: 0, to: 50 }]);
  });

  it('collects nothing while disabled (live, offline)', () => {
    const { collector } = setup();
    collector.enabled = false;
    collector.onSeek(0, 100);
    expect(collector.drain()).toEqual([]);
  });
});
