/**
 * Timeline reactions in fullscreen (UX-ROADMAP step 13). The site owns the
 * data: it fetches the buckets, applies the spoiler rule (only moments the
 * viewer has reached) and posts the result as `{action:'reactionsHere',
 * visible, signedIn, here}`. The player only draws the bar while fullscreen
 * (the site's strip under the player is hidden there) and posts
 * `{action:'reactionTap', reaction, time}`; the site makes the API call, since
 * the cross-origin iframe cannot.
 *
 * Byte-identical in tau-website and animecix-v2 — see skipSegments.ts.
 */

export type TimelineReaction = 'laugh' | 'cry' | 'shock' | 'fire' | 'skull';

/** Same order and labels as the site's strip (angular reactions.service.ts). */
export const TIMELINE_REACTIONS: { id: TimelineReaction; label: string }[] = [
  { id: 'laugh', label: 'Güldüm' },
  { id: 'cry', label: 'Ağladım' },
  { id: 'shock', label: 'Şok oldum' },
  { id: 'fire', label: 'Efsane' },
  { id: 'skull', label: 'Öldüm' },
];

const IDS = new Set<string>(TIMELINE_REACTIONS.map((r) => r.id));

export function isTimelineReaction(value: unknown): value is TimelineReaction {
  return typeof value === 'string' && IDS.has(value);
}

export interface ReactionsState {
  /** Guests see the bar too; a tap asks the site to sign in. */
  signedIn: boolean;
  /** "N kişi burada" — already spoiler-filtered by the site. */
  here: { count: number; reaction: TimelineReaction } | null;
}

/** null = hide the bar (off, live, group-watch rules decided by the site, or malformed). */
export function sanitizeReactionsState(raw: unknown): ReactionsState | null {
  if (!raw || typeof raw !== 'object') return null;
  const data = raw as Record<string, unknown>;
  if (data.visible !== true) return null;
  let here: ReactionsState['here'] = null;
  const h = data.here as Record<string, unknown> | null | undefined;
  if (h && typeof h === 'object') {
    const count = Math.floor(Number(h.count));
    if (Number.isFinite(count) && count > 0 && isTimelineReaction(h.reaction)) {
      here = { count: Math.min(count, 999999), reaction: h.reaction };
    }
  }
  return { signedIn: data.signedIn === true, here };
}
