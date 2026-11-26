import { useEffect, useRef, useState } from 'react';
import { useMediaPlayer, useMediaState } from '@vidstack/react';
import {
  findActiveSegment,
  readAutoSkip,
  shouldAutoSkip,
  writeAutoSkip,
  type Segment,
} from './skipSegments';
import { markProgrammaticSeek } from './seekCollector';

/** How long "Geri al" stays up after an automatic skip. */
const UNDO_VISIBLE_MS = 6000;

interface SmartSkipProps {
  meta: Record<string, unknown> | null;
  /** Series key for the auto-skip preference (title id). */
  seriesKey: string | undefined;
  episodeNumber: string | number | undefined;
  /** Markers came from a signed most-sought request. */
  trusted: boolean;
  /** Live and group-watch sessions never jump on their own. */
  autoSkipAllowed: boolean;
}

/**
 * Labelled skip button ("Openingi Atla" / "Endingi Atla" / "Özeti Atla"),
 * the per-series "otomatik atla" toggle on openings and the "Geri al" undo
 * after an automatic skip (UX-ROADMAP step 4).
 */
export function SmartSkip({ meta, seriesKey, episodeNumber, trusted, autoSkipAllowed }: SmartSkipProps) {
  const player = useMediaPlayer();
  const currentTime = useMediaState('currentTime');
  const duration = useMediaState('duration');
  const [autoSkip, setAutoSkip] = useState(() => readAutoSkip(seriesKey));
  const [undo, setUndo] = useState<Segment | null>(null);
  /** Segments already auto-skipped (or undone) this episode — never twice. */
  const handledRef = useRef(new Set<string>());

  useEffect(() => {
    setAutoSkip(readAutoSkip(seriesKey));
  }, [seriesKey]);

  useEffect(() => {
    handledRef.current.clear();
    setUndo(null);
  }, [meta]);

  useEffect(() => {
    if (!undo) return;
    const timer = window.setTimeout(() => setUndo(null), UNDO_VISIBLE_MS);
    return () => clearTimeout(timer);
  }, [undo]);

  const active = findActiveSegment(meta, currentTime, duration);

  // Automatic opening skip.
  useEffect(() => {
    if (!player || !active || !autoSkipAllowed) return;
    const id = `${active.key}:${active.segment.from}`;
    if (handledRef.current.has(id)) return;
    if (
      !shouldAutoSkip({
        enabled: autoSkip,
        trusted,
        kind: active.kind,
        episodeNumber,
        segment: active.segment,
        duration,
      })
    ) {
      return;
    }
    handledRef.current.add(id);
    markProgrammaticSeek();
    player.currentTime = active.segment.to;
    setUndo(active.segment);
  }, [player, active, autoSkip, autoSkipAllowed, trusted, episodeNumber, duration]);

  if (!player) return null;

  if (undo) {
    return (
      <div className="skip-group">
        <span className="skip-note">Opening atlandı</span>
        <button
          type="button"
          className="skip"
          onClick={() => {
            markProgrammaticSeek();
            player.currentTime = undo.from;
            setUndo(null);
          }}
        >
          Geri al
        </button>
      </div>
    );
  }

  if (!active) return null;
  const target = active.segment.to;
  const canToggle = active.kind === 'opening' && !!seriesKey;

  return (
    <div className="skip-group">
      {canToggle && (
        <label className="skip-auto" title="Bu seride openingi otomatik atla (2. bölümden itibaren)">
          <input
            type="checkbox"
            checked={autoSkip}
            onChange={(event) => {
              const enabled = event.target.checked;
              setAutoSkip(enabled);
              if (seriesKey) writeAutoSkip(seriesKey, enabled);
            }}
          />
          <span>Bu seride otomatik atla</span>
        </label>
      )}
      <button
        type="button"
        className="skip"
        aria-label={active.label}
        onClick={() => {
          markProgrammaticSeek();
          player.currentTime = target;
          player.play().catch(() => {});
        }}
      >
        {active.label}
      </button>
    </div>
  );
}
