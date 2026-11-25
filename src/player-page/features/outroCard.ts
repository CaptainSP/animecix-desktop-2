/**
 * In-player outro card (UX-ROADMAP step 8, phase 2). The site shows its own
 * card over the iframe, which a fullscreen iframe hides; so the site mirrors
 * it with `{action:'outroCard', visible, nextLabel, nextName, slotLabel,
 * seconds}` and the player draws it while fullscreen. The site's countdown is
 * the one that advances — the player's buttons only post `outroChoice`.
 *
 * Byte-identical in tau-website and animecix-v2 — see skipSegments.ts.
 */

export interface OutroCard {
  /** "5. Bölüm" — null when the viewer is caught up. */
  nextLabel: string | null;
  nextName: string | null;
  /** "Perşembe ~21:30" for the caught-up variant; null → "Yeni bölüm yakında". */
  slotLabel: string | null;
  /** Countdown start (0 = none). */
  seconds: number;
}

export type OutroChoice = 'next' | 'stay' | 'close';

function text(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, max) : null;
}

/** null = hide the card (also for anything malformed). */
export function sanitizeOutroCard(raw: unknown): OutroCard | null {
  if (!raw || typeof raw !== 'object') return null;
  const data = raw as Record<string, unknown>;
  if (data.visible !== true) return null;
  const nextLabel = text(data.nextLabel, 60);
  const slotLabel = text(data.slotLabel, 60);
  const seconds = Number(data.seconds);
  return {
    nextLabel,
    nextName: nextLabel ? text(data.nextName, 80) : null,
    slotLabel: nextLabel ? null : slotLabel,
    seconds: nextLabel && Number.isFinite(seconds) ? Math.max(0, Math.min(30, Math.floor(seconds))) : 0,
  };
}
