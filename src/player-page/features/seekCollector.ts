/**
 * Collects the viewer's own seeks for the seek heat map (UX-ROADMAP step 1).
 *
 * Only deliberate seeks count: a scrub becomes one `{from, to}` once the
 * playhead has been still for SEEK_SETTLE_MS, short hops are dropped, and
 * anything the player does by itself (parent `seek`, shared `?t=`, resume
 * position, skip button / auto-skip, episode change) is excluded by calling
 * markProgrammaticSeek() just before it moves the playhead.
 *
 * Byte-identical in tau-website and animecix-v2 — see skipSegments.ts.
 */

export interface SeekEvent {
  from: number;
  to: number;
}

/** A scrub is one event once the playhead stops moving for this long. */
export const SEEK_SETTLE_MS = 800;
/** Hops shorter than this are nudges, not "go back and rewatch". */
export const MIN_SEEK_DELTA_SECONDS = 3;
/** Per episode, so one restless viewer cannot dominate a bucket. */
export const MAX_EVENTS_PER_EPISODE = 30;
/**
 * How long after a programmatic seek the player's own `seeking` events are
 * ignored. Covers the async settle of a source swap.
 */
export const PROGRAMMATIC_WINDOW_MS = 1500;
/** How often the batch goes to the parent. */
export const SEEK_FLUSH_INTERVAL_MS = 60_000;

export class SeekCollector {
  private events: SeekEvent[] = [];
  private committed = 0;
  private pendingFrom: number | null = null;
  private pendingTo = 0;
  private lastMoveAt = 0;
  private suppressUntil = 0;
  enabled = true;

  constructor(private readonly now: () => number = () => Date.now()) {}

  /** The next seeks (for PROGRAMMATIC_WINDOW_MS) are the player's, not the viewer's. */
  markProgrammatic(windowMs = PROGRAMMATIC_WINDOW_MS): void {
    this.suppressUntil = this.now() + windowMs;
    this.pendingFrom = null;
  }

  /**
   * A `seeking` event. `from` is the last playhead position seen before the
   * seek began; for a scrub only the first one counts.
   */
  onSeek(from: number, to: number): void {
    if (!this.enabled) return;
    if (this.now() < this.suppressUntil) {
      this.pendingFrom = null;
      return;
    }
    if (!Number.isFinite(from) || !Number.isFinite(to)) return;
    if (this.pendingFrom === null) this.pendingFrom = from;
    this.pendingTo = to;
    this.lastMoveAt = this.now();
  }

  /** Commits a scrub that has settled. `force` commits whatever is pending. */
  flushSettled(force = false): void {
    if (this.pendingFrom === null) return;
    if (!force && this.now() - this.lastMoveAt < SEEK_SETTLE_MS) return;
    const from = Math.round(this.pendingFrom);
    const to = Math.round(this.pendingTo);
    this.pendingFrom = null;
    if (Math.abs(to - from) < MIN_SEEK_DELTA_SECONDS) return;
    if (this.committed >= MAX_EVENTS_PER_EPISODE) return;
    this.committed++;
    this.events.push({ from: Math.max(0, from), to: Math.max(0, to) });
  }

  /** Hands over everything collected so far (pending scrub included). */
  drain(): SeekEvent[] {
    this.flushSettled(true);
    const out = this.events;
    this.events = [];
    return out;
  }

  /** New episode: the per-episode cap starts over. Call after drain(). */
  reset(): void {
    this.events = [];
    this.committed = 0;
    this.pendingFrom = null;
  }
}

/** One per page; every programmatic seek in the player goes through it. */
export const seekCollector = new SeekCollector();

export function markProgrammaticSeek(windowMs?: number): void {
  seekCollector.markProgrammatic(windowMs);
}
