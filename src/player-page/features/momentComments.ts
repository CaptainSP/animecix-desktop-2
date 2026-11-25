/**
 * Moment comments: liked, time-stamped episode comments that surface in the
 * player when playback reaches their second (UX-ROADMAP step 16).
 *
 * The parent sends the list once per episode (`{action:'momentComments'}`);
 * everything below decides when one card shows. Pure, so it is testable.
 *
 * Byte-identical in tau-website and animecix-v2 — see skipSegments.ts.
 */

export interface MomentComment {
  id: string | number;
  t: number;
  text: string;
  userName: string;
  avatar?: string | null;
  likes: number;
}

export interface MomentSlot {
  item: MomentComment;
  /** Other comments in the same window, shown as "+N". */
  extra: number;
}

interface Range {
  from: number;
  to: number;
}

/** Comments within one window compete; the most liked one shows. */
export const MOMENT_WINDOW_SECONDS = 30;
/** At most one card per minute of wall-clock time. */
export const MIN_GAP_BETWEEN_CARDS_MS = 60_000;
/** No card right after a seek — the viewer is looking for something. */
export const QUIET_AFTER_SEEK_MS = 3_000;
/** A card that would start later than this past its second is stale. */
export const LATE_TOLERANCE_SECONDS = 2;
export const CARD_VISIBLE_MS = 6_000;
export const MAX_TEXT_LENGTH = 120;
/** ✕ this many times in one session → offer to turn the feature off (once). */
export const DISMISSALS_BEFORE_HINT = 3;

export const MOMENT_PREF_KEY = 'tau-moment-comments';
export const MOMENT_HINT_KEY = 'tau-moment-comments-hint-shown';

function clampText(text: string): string {
  const firstLine = text.split(/\r?\n/).find((line) => line.trim() !== '') ?? '';
  const trimmed = firstLine.trim();
  return trimmed.length > MAX_TEXT_LENGTH ? trimmed.slice(0, MAX_TEXT_LENGTH - 1) + '…' : trimmed;
}

/** Only http(s) avatars; anything else renders the initial instead. */
export function safeAvatar(url: unknown): string | null {
  if (typeof url !== 'string') return null;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed.href : null;
  } catch {
    return null;
  }
}

/** Validates what the parent sent; drops anything malformed. */
export function sanitizeMoments(raw: unknown): MomentComment[] {
  if (!Array.isArray(raw)) return [];
  const out: MomentComment[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue;
    const e = entry as Record<string, unknown>;
    const t = Number(e.t);
    const id = e.id;
    if (!Number.isFinite(t) || t < 0) continue;
    if (typeof id !== 'string' && typeof id !== 'number') continue;
    const text = typeof e.text === 'string' ? clampText(e.text) : '';
    if (!text) continue;
    out.push({
      id,
      t,
      text,
      userName: typeof e.userName === 'string' ? e.userName.slice(0, 40) : '',
      avatar: safeAvatar(e.avatar),
      likes: Math.max(0, Math.floor(Number(e.likes) || 0)),
    });
  }
  return out;
}

/** One slot per 30 s window: the most liked comment, plus how many it beat. */
export function groupMoments(items: MomentComment[]): MomentSlot[] {
  const windows = new Map<number, MomentComment[]>();
  for (const item of items) {
    const key = Math.floor(item.t / MOMENT_WINDOW_SECONDS);
    const list = windows.get(key) ?? [];
    list.push(item);
    windows.set(key, list);
  }
  return [...windows.values()]
    .map((list) => {
      const best = [...list].sort((a, b) => b.likes - a.likes || a.t - b.t)[0];
      return { item: best, extra: list.length - 1 };
    })
    .sort((a, b) => a.item.t - b.item.t);
}

function inRanges(time: number, ranges: Range[]): boolean {
  return ranges.some((range) => time >= range.from && time < range.to);
}

export class MomentScheduler {
  private slots: MomentSlot[] = [];
  private shown = new Set<string>();
  private dismissed = new Set<string>();
  private dismissals = 0;
  private lastShownAt = -Infinity;
  private lastSeekAt = -Infinity;

  constructor(private readonly now: () => number = () => Date.now()) {}

  /** New episode or new list. Dismissals are per episode, per session. */
  setItems(items: MomentComment[]): void {
    this.slots = groupMoments(items);
    this.shown.clear();
    this.dismissed.clear();
    this.lastShownAt = -Infinity;
  }

  get size(): number {
    return this.slots.length;
  }

  noteSeek(): void {
    this.lastSeekAt = this.now();
  }

  /**
   * The slot to show at `time`, or null. Marks it shown, so each comment
   * appears at most once per episode load.
   */
  next(time: number, blocked: Range[]): MomentSlot | null {
    const now = this.now();
    if (now - this.lastSeekAt < QUIET_AFTER_SEEK_MS) return null;
    if (now - this.lastShownAt < MIN_GAP_BETWEEN_CARDS_MS) return null;
    if (inRanges(time, blocked)) return null;
    for (const slot of this.slots) {
      const key = String(slot.item.id);
      if (this.shown.has(key) || this.dismissed.has(key)) continue;
      if (inRanges(slot.item.t, blocked)) continue;
      if (time >= slot.item.t && time - slot.item.t <= LATE_TOLERANCE_SECONDS) {
        this.shown.add(key);
        this.lastShownAt = now;
        return slot;
      }
    }
    return null;
  }

  /** ✕ on a card. Returns true when it is time to offer turning the feature off. */
  dismiss(id: string | number, hintAlreadyShown: boolean): boolean {
    this.dismissed.add(String(id));
    this.dismissals++;
    return !hintAlreadyShown && this.dismissals >= DISMISSALS_BEFORE_HINT;
  }
}

export function readMomentPref(): boolean {
  try {
    return localStorage.getItem(MOMENT_PREF_KEY) !== '0';
  } catch {
    return true;
  }
}

export function writeMomentPref(enabled: boolean): void {
  try {
    localStorage.setItem(MOMENT_PREF_KEY, enabled ? '1' : '0');
  } catch {
    /* non-fatal */
  }
}

export function readHintShown(): boolean {
  try {
    return localStorage.getItem(MOMENT_HINT_KEY) === '1';
  } catch {
    return false;
  }
}

export function writeHintShown(): void {
  try {
    localStorage.setItem(MOMENT_HINT_KEY, '1');
  } catch {
    /* non-fatal */
  }
}
