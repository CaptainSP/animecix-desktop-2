import { useEffect, useState } from 'react';

/**
 * Codec-aware view of the MP4 quality ladder tau returns.
 *
 * The AI upscaler (newgen-upscale, see animecix-js docs/upscale.md) adds rows
 * marked `upscaled: true`: 2160p in AV1 for 1080p episodes, 1080p in H.264 for
 * 720p ones. Rows without `codec` predate it and are H.264.
 *
 *  - AV1 rows are listed only where the browser decodes AV1 4K in hardware
 *    (`mediaCapabilities` supported + powerEfficient); software AV1 stutters at
 *    4K, and a row the device cannot play is worse than none.
 *  - An upscaled 2160p row is never picked by "Otomatik"; only a viewer's own
 *    pick (or a stored one) plays it.
 *
 * Kept byte-identical with animecix-v2/src/player-page/features/.
 */

export interface LadderRow {
  label: string;
  url: string;
  size: number;
  codec?: string;
  upscaled?: boolean;
}

/** Below this height an upscaled row may still be auto-picked (upscaled 1080p). */
const MANUAL_ONLY_MIN_HEIGHT = 2160;

/** "1080p" → 1080; NaN when the label has no number. */
export function rowHeight(label: string): number {
  return parseInt(String(label).replace(/\D+/g, ' ').trim().split(' ')[0], 10);
}

export function rowCodec(row: LadderRow): string {
  return typeof row.codec === 'string' && row.codec ? row.codec.toLowerCase() : 'h264';
}

/**
 * Drops AV1 rows unless AV1 hardware decoding is known to work. `null` (not
 * yet known) drops them too, so a row is never offered and then withdrawn.
 */
export function filterSupportedRows<T extends LadderRow>(rows: readonly T[], av1: boolean | null): T[] {
  return rows.filter((row) => rowCodec(row) !== 'av1' || av1 === true);
}

/** Whether any row needs the AV1 check before the ladder can be built. */
export function hasAv1Rows(rows: readonly LadderRow[]): boolean {
  return rows.some((row) => rowCodec(row) === 'av1');
}

/** Heights of upscaled rows (for the "AI" tag in the quality menu). */
export function upscaledHeights(rows: readonly LadderRow[]): Set<number> {
  const out = new Set<number>();
  for (const row of rows) {
    const height = rowHeight(row.label);
    if (row.upscaled === true && Number.isFinite(height)) out.add(height);
  }
  return out;
}

/** Heights "Otomatik" must never land on: upscaled 2160p and above. */
export function manualOnlyHeights(rows: readonly LadderRow[]): Set<number> {
  const out = new Set<number>();
  for (const height of upscaledHeights(rows)) {
    if (height >= MANUAL_ONLY_MIN_HEIGHT) out.add(height);
  }
  return out;
}

/** Menu label: "2160p" or "2160p (AI)" for an upscaled row. */
export function qualityLabel(height: number, upscaled: ReadonlySet<number> | undefined): string {
  return upscaled?.has(height) ? `${height}p (AI)` : `${height}p`;
}

/**
 * The quality the auto pick should fall back to when it chose a manual-only
 * one: the highest of the rest. Null when there is nothing else.
 */
export function autoFallback<T extends { height: number }>(
  qualities: readonly T[],
  manualOnly: ReadonlySet<number>
): T | null {
  let best: T | null = null;
  for (const quality of qualities) {
    if (manualOnly.has(quality.height)) continue;
    if (!best || quality.height > best.height) best = quality;
  }
  return best;
}

// Same probe the spec names: 4K AV1 at a typical anime bitrate.
const AV1_4K_PROBE = {
  type: 'file',
  video: {
    contentType: 'video/mp4; codecs="av01.0.12M.08"',
    width: 3840,
    height: 2160,
    bitrate: 15_000_000,
    framerate: 24,
  },
} as const;

let av1Probe: Promise<boolean> | null = null;
const av1Listeners = new Set<(value: boolean) => void>();

/** True when the browser decodes 4K AV1 power-efficiently (in hardware). Cached. */
export function detectAv1HardwareDecode(): Promise<boolean> {
  if (!av1Probe) {
    av1Probe = (async () => {
      try {
        const capabilities = (globalThis.navigator as Navigator | undefined)?.mediaCapabilities;
        if (!capabilities?.decodingInfo) return false;
        const info = await capabilities.decodingInfo(AV1_4K_PROBE as unknown as MediaDecodingConfiguration);
        return !!(info.supported && info.powerEfficient);
      } catch {
        return false; // non-fatal: no AV1 row is offered
      }
    })();
  }
  return av1Probe;
}

/**
 * An AV1 row failed to play although the probe said yes: hide AV1 rows for
 * the rest of the session, so the ladder falls back to H.264.
 */
export function markAv1Failed(): void {
  av1Probe = Promise.resolve(false);
  for (const listener of av1Listeners) listener(false);
}

/** `null` until the probe answers, then whether AV1 rows may be listed. */
export function useAv1Support(): boolean | null {
  const [supported, setSupported] = useState<boolean | null>(null);
  useEffect(() => {
    let alive = true;
    const listener = (value: boolean) => {
      if (alive) setSupported(value);
    };
    av1Listeners.add(listener);
    detectAv1HardwareDecode().then(listener);
    return () => {
      alive = false;
      av1Listeners.delete(listener);
    };
  }, []);
  return supported;
}
