/**
 * Skip markers, chapter cues and the per-series auto-skip preference
 * (UX-ROADMAP step 4).
 *
 * Kept free of project imports so the file is byte-identical in tau-website
 * (src/components/features/) and animecix-v2 (src/player-page/features/).
 * The desktop copy is unit tested in animecix-v2/tests/player-page/.
 */

export interface Segment {
  from: number;
  to: number;
  count?: number;
}

/** What a meta key means to the viewer. `null` when we do not recognise it. */
export type SegmentKind = 'opening' | 'ending' | 'recap';

export interface ActiveSegment {
  key: string;
  kind: SegmentKind | null;
  segment: Segment;
  label: string;
}

/**
 * Longest stretch we accept as a skippable segment. An OP/ED runs ~90 s and a
 * recap rarely passes two minutes; anything longer is bad data, and auto-skip
 * acting on it would throw the viewer past real content.
 */
const MAX_SEGMENT_SECONDS = 240;
/** Slack for markers measured against a slightly different encode. */
const DURATION_SLACK_SECONDS = 5;

const KIND_BY_KEY: Record<string, SegmentKind> = {
  intro: 'opening',
  opening: 'opening',
  op: 'opening',
  outro: 'ending',
  ending: 'ending',
  ed: 'ending',
  recap: 'recap',
  summary: 'recap',
};

const SKIP_LABELS: Record<SegmentKind, string> = {
  opening: 'Openingi Atla',
  ending: 'Endingi Atla',
  recap: 'Özeti Atla',
};

const CHAPTER_LABELS: Record<SegmentKind, string> = {
  opening: 'Opening',
  ending: 'Ending',
  recap: 'Özet',
};

const GENERIC_SKIP_LABEL = 'Bu Kısmı Atla';
const CONTENT_CHAPTER_LABEL = 'Bölüm';

export function segmentKind(key: string): SegmentKind | null {
  return KIND_BY_KEY[key.toLowerCase()] ?? null;
}

export function skipLabel(key: string): string {
  const kind = segmentKind(key);
  return kind ? SKIP_LABELS[kind] : GENERIC_SKIP_LABEL;
}

/**
 * Past this share of the episode an "opening" is really the ending (and before
 * it an "ending" is the opening). Crowd-sourced markers often store the only
 * skippable stretch under `intro` even when the series has an ED but no OP.
 */
const ENDING_POSITION_RATIO = 0.5;

/** segmentKind, corrected by where the segment sits in the episode. */
export function segmentKindAt(key: string, segment: Segment, duration?: number): SegmentKind | null {
  const kind = segmentKind(key);
  if (!kind || kind === 'recap' || !duration || !Number.isFinite(duration) || duration <= 0) {
    return kind;
  }
  const middle = (segment.from + segment.to) / 2;
  const late = middle > duration * ENDING_POSITION_RATIO;
  if (kind === 'opening' && late) return 'ending';
  if (kind === 'ending' && !late) return 'opening';
  return kind;
}

export function isSegment(value: unknown): value is Segment {
  if (!value || typeof value !== 'object') return false;
  const { from, to } = value as Record<string, unknown>;
  return (
    typeof from === 'number' &&
    typeof to === 'number' &&
    Number.isFinite(from) &&
    Number.isFinite(to) &&
    to > from
  );
}

/** A segment we are willing to act on without the viewer asking. */
export function isPlausibleSegment(segment: Segment, duration?: number): boolean {
  if (!isSegment(segment)) return false;
  if (segment.from < 0) return false;
  if (segment.to - segment.from > MAX_SEGMENT_SECONDS) return false;
  if (duration && duration > 0 && segment.to > duration + DURATION_SLACK_SECONDS) {
    return false;
  }
  return true;
}

/**
 * Every `{from, to}` entry in the meta object. Song data (`music`,
 * `outro_music`) has no top-level from/to and is skipped by shape, which is
 * also why in-episode songs (step 9) must never carry top-level from/to:
 * anything that does becomes a skip button.
 */
export function listSegments(
  meta: Record<string, unknown> | null | undefined
): { key: string; segment: Segment }[] {
  if (!meta || typeof meta !== 'object') return [];
  const out: { key: string; segment: Segment }[] = [];
  for (const key of Object.keys(meta)) {
    const value = meta[key];
    if (isSegment(value) && value.to > 0) out.push({ key, segment: value });
  }
  return out;
}

export function findActiveSegment(
  meta: Record<string, unknown> | null | undefined,
  time: number,
  duration?: number
): ActiveSegment | null {
  for (const { key, segment } of listSegments(meta)) {
    if (time > segment.from && time < segment.to) {
      const kind = segmentKindAt(key, segment, duration);
      return { key, kind, segment, label: kind ? SKIP_LABELS[kind] : GENERIC_SKIP_LABEL };
    }
  }
  return null;
}

/**
 * Where the ending starts, from the skip markers: the earliest plausible
 * segment whose position-corrected kind is `ending` (so a late `intro` counts).
 * Null when the markers have none or the duration is unknown. The site opens
 * its outro card here when the song data has no ED `at`.
 */
export function endingStart(
  meta: Record<string, unknown> | null | undefined,
  duration?: number
): number | null {
  if (!duration || !Number.isFinite(duration) || duration <= 0) return null;
  let best: number | null = null;
  for (const { key, segment } of listSegments(meta)) {
    if (segmentKindAt(key, segment, duration) !== 'ending') continue;
    if (!isPlausibleSegment(segment, duration)) continue;
    if (best === null || segment.from < best) best = segment.from;
  }
  return best === null ? null : Math.max(0, Math.floor(best));
}

/** Opening/ending/recap ranges — where moment comments must stay out of the way. */
export function blockedRanges(
  meta: Record<string, unknown> | null | undefined
): Segment[] {
  return listSegments(meta)
    .filter(({ key }) => segmentKind(key) !== null)
    .map(({ segment }) => segment);
}

export interface ChapterCue {
  startTime: number;
  endTime: number;
  text: string;
}

/**
 * Chapter cues for the seek bar: the known segments plus "Bölüm" filler, so
 * the whole timeline is covered and the slider splits cleanly. Empty when
 * there is nothing worth marking.
 */
export function buildChapterCues(
  meta: Record<string, unknown> | null | undefined,
  duration: number
): ChapterCue[] {
  if (!duration || !Number.isFinite(duration) || duration <= 0) return [];

  const marked = listSegments(meta)
    .map(({ key, segment }) => ({ kind: segmentKindAt(key, segment, duration), segment }))
    .filter(
      (entry): entry is { kind: SegmentKind; segment: Segment } =>
        entry.kind !== null && isPlausibleSegment(entry.segment, duration)
    )
    .sort((a, b) => a.segment.from - b.segment.from);

  const cues: ChapterCue[] = [];
  let cursor = 0;
  for (const { kind, segment } of marked) {
    const start = Math.max(segment.from, cursor);
    const end = Math.min(segment.to, duration);
    if (end - start < 1) continue; // overlaps the previous one
    if (start - cursor >= 1) {
      cues.push({ startTime: cursor, endTime: start, text: CONTENT_CHAPTER_LABEL });
    }
    cues.push({ startTime: start, endTime: end, text: CHAPTER_LABELS[kind] });
    cursor = end;
  }
  if (cues.length === 0) return [];
  if (duration - cursor >= 1) {
    cues.push({ startTime: cursor, endTime: duration, text: CONTENT_CHAPTER_LABEL });
  }
  return cues;
}

// ---------------------------------------------------------------------------
// Per-series auto-skip ("Bu seride openingi otomatik atla")
// ---------------------------------------------------------------------------

export const AUTO_SKIP_STORAGE_KEY = 'tau-auto-skip-opening';

function readAutoSkipMap(): Record<string, boolean> {
  try {
    const raw = localStorage.getItem(AUTO_SKIP_STORAGE_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, boolean>) : {};
  } catch {
    return {};
  }
}

export function readAutoSkip(seriesKey: string | number | null | undefined): boolean {
  if (seriesKey === null || seriesKey === undefined || seriesKey === '') return false;
  return readAutoSkipMap()[String(seriesKey)] === true;
}

export function writeAutoSkip(seriesKey: string | number, enabled: boolean): void {
  const map = readAutoSkipMap();
  if (enabled) map[String(seriesKey)] = true;
  else delete map[String(seriesKey)];
  try {
    localStorage.setItem(AUTO_SKIP_STORAGE_KEY, JSON.stringify(map));
  } catch {
    /* storage full or blocked — the preference just does not stick */
  }
}

export interface AutoSkipInput {
  enabled: boolean;
  /** Only signed most-sought answers: a bad signature gets random fake markers. */
  trusted: boolean;
  kind: SegmentKind | null;
  episodeNumber: string | number | null | undefined;
  segment: Segment;
  duration?: number;
}

/**
 * Openings only, and only from the second episode on, so a first-time viewer
 * still hears the song and sees its Spotify card.
 */
export function shouldAutoSkip(input: AutoSkipInput): boolean {
  if (!input.enabled || !input.trusted) return false;
  if (input.kind !== 'opening') return false;
  const episode = Number(input.episodeNumber);
  if (!Number.isFinite(episode) || episode < 2) return false;
  return isPlausibleSegment(input.segment, input.duration);
}

// ---------------------------------------------------------------------------
// In-episode songs (step 9). Carried as `meta.songs[]` with start/end — never
// top-level from/to, or listSegments() would turn them into skip buttons.
// ---------------------------------------------------------------------------

export interface SongData {
  title: string;
  artist: string;
  album?: string;
  spotify_url?: string;
  cover_art?: string;
}

/** The in-episode song playing at `time`, if the meta lists one. */
export function findActiveSong(
  meta: Record<string, unknown> | null | undefined,
  time: number
): SongData | null {
  const songs = meta?.songs;
  if (!Array.isArray(songs)) return null;
  for (const entry of songs) {
    if (!entry || typeof entry !== 'object') continue;
    const { start, end, music } = entry as { start?: unknown; end?: unknown; music?: unknown };
    if (typeof start !== 'number' || typeof end !== 'number' || !(end > start)) continue;
    if (time < start || time >= end) continue;
    if (!music || typeof music !== 'object') continue;
    const song = music as Partial<SongData>;
    if (typeof song.title !== 'string' || typeof song.artist !== 'string') continue;
    return safeSongLinks(song as SongData);
  }
  return null;
}

/** http(s) only — React does not block `javascript:` in href/src, it only warns. */
function httpUrl(url: unknown): string | undefined {
  if (typeof url !== 'string') return undefined;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed.href : undefined;
  } catch {
    return undefined;
  }
}

/** The song card links out and shows cover art; drop any URL that is not http(s). */
export function safeSongLinks<T extends { spotify_url?: unknown; cover_art?: unknown }>(song: T): T {
  return { ...song, spotify_url: httpUrl(song.spotify_url), cover_art: httpUrl(song.cover_art) };
}
