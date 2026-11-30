// Picks a download URL from whatever qualities the encoder produced.
// No quality is guaranteed to exist (not even 480p) — the choice is always
// made from the list we were given.

import type { QualityPref } from './autodownload.types';

export interface QualityOption {
  label: string;
  url: string;
  size?: number;
  /** AI-upscaled row (4K AV1 / 1080p from 720p); downloads prefer originals. */
  upscaled?: boolean;
}

function heightOf(label: string): number {
  return parseInt(label, 10) || 0;
}

/**
 * 'best' → highest height. A cap → highest at or below the cap; when every
 * option is above the cap, the lowest one (something beats nothing).
 * HTTPS-only per T-03-13; non-https entries are ignored.
 */
export function pickQuality(options: QualityOption[], pref: QualityPref): QualityOption | null {
  const https = options.filter((o) => typeof o.url === 'string' && o.url.startsWith('https://'));
  if (https.length === 0) return null;
  // Upscaled rows are for streaming: 4K AV1 is ~700 MB and needs hardware AV1
  // to play offline. They are only a last resort.
  const originals = https.filter((o) => o.upscaled !== true);
  const usable = originals.length ? originals : https;
  const sorted = [...usable].sort((a, b) => heightOf(b.label) - heightOf(a.label));
  if (pref === 'best') return sorted[0];
  const cap = parseInt(pref, 10);
  if (!Number.isFinite(cap) || cap <= 0) return sorted[0];
  return sorted.find((o) => heightOf(o.label) <= cap) ?? sorted[sorted.length - 1];
}

export function normaliseQualityPref(input: unknown): QualityPref {
  if (input === 'best' || input === undefined || input === null || input === '') return 'best';
  const n = parseInt(String(input), 10);
  if (!Number.isFinite(n) || n <= 0 || n > 4320) return 'best';
  return String(n) as QualityPref;
}
