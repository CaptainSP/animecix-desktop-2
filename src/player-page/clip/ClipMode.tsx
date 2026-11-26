import { useEffect, useRef, useState } from 'react';
import { useMediaPlayer, useMediaState } from '@vidstack/react';
import { ClipIcon } from '@vidstack/react/icons';
import { postToParent } from '../hooks/useParentMessages';
import { markProgrammaticSeek } from '../features/seekCollector';
import {
  MAX_CLIP_SECONDS,
  MIN_CLIP_SECONDS,
  clampSecond,
  clipLength,
  clipRequestMessage,
  formatClock,
  isValidClip,
  type ClipRange,
  type ClipSourceEntry,
} from './clipRange';
import './ClipMode.css';

export interface ActiveCaption {
  id: number;
  label: string;
}

interface ClipModeProps {
  range: ClipRange | null;
  onRangeChange: (range: ClipRange | null) => void;
  /** The caption showing right now, mapped to data.subs[i] (animecix-js Caption.id). */
  getActiveCaption: () => ActiveCaption | null;
  /** MP4 quality list of the current episode (empty for HLS/offline). */
  sources?: ClipSourceEntry[];
}

/**
 * Desktop clip mode (UX-ROADMAP step 14). The video keeps playing; the viewer
 * marks start/end with "Şu an" and ±1 s, previews, and asks the site to cut
 * it with `{action:'clipRequest'}`. Vidstack's clipStartTime/clipEndTime are
 * deliberately NOT used — they shift currentTime/duration for everything
 * else (currentTime reports, resume, the parent's seek).
 */
export function ClipMode({ range, onRangeChange, getActiveCaption, sources = [] }: ClipModeProps) {
  const player = useMediaPlayer();
  const currentTime = useMediaState('currentTime');
  const duration = useMediaState('duration');
  const [withCaptions, setWithCaptions] = useState(true);
  const [caption, setCaption] = useState<ActiveCaption | null>(null);
  const [sent, setSent] = useState(false);
  const previewEndRef = useRef<number | null>(null);

  useEffect(() => {
    if (range) setCaption(getActiveCaption());
    setSent(false);
  }, [range, getActiveCaption]);

  // "Önizle" stops once playback passes the end.
  useEffect(() => {
    const end = previewEndRef.current;
    if (end !== null && currentTime >= end && player) {
      previewEndRef.current = null;
      player.pause();
    }
  }, [currentTime, player]);

  if (!range || !player) return null;

  const length = clipLength(range);
  const valid = isValidClip(range, duration);
  const set = (next: ClipRange) => onRangeChange(next);
  const now = clampSecond(currentTime, duration);

  const lengthHint =
    length < MIN_CLIP_SECONDS
      ? `En az ${MIN_CLIP_SECONDS} sn`
      : length > MAX_CLIP_SECONDS
        ? `En fazla ${MAX_CLIP_SECONDS} sn`
        : null;

  return (
    <div className="clip-panel" role="dialog" aria-label="Klip kırp">
      <div className="clip-row">
        <span className="clip-label">Başlangıç</span>
        <button type="button" onClick={() => set({ ...range, start: clampSecond(range.start - 1, duration) })}>
          −1
        </button>
        <span className="clip-time">{formatClock(range.start)}</span>
        <button type="button" onClick={() => set({ ...range, start: clampSecond(range.start + 1, duration) })}>
          +1
        </button>
        <button type="button" className="clip-now" onClick={() => set({ ...range, start: now })}>
          Şu an
        </button>
      </div>
      <div className="clip-row">
        <span className="clip-label">Bitiş</span>
        <button type="button" onClick={() => set({ ...range, end: clampSecond(range.end - 1, duration) })}>
          −1
        </button>
        <span className="clip-time">{formatClock(range.end)}</span>
        <button type="button" onClick={() => set({ ...range, end: clampSecond(range.end + 1, duration) })}>
          +1
        </button>
        <button type="button" className="clip-now" onClick={() => set({ ...range, end: now })}>
          Şu an
        </button>
      </div>
      <div className="clip-row clip-meta">
        <span className={valid ? 'clip-length' : 'clip-length clip-invalid'}>
          {Math.max(0, length)} sn{lengthHint ? ` · ${lengthHint}` : ''}
        </span>
        <label className="clip-captions">
          <input
            type="checkbox"
            checked={withCaptions && !!caption}
            disabled={!caption}
            onChange={(event) => setWithCaptions(event.target.checked)}
          />
          {caption ? `Altyazılı: ${caption.label}` : 'Altyazısız'}
        </label>
      </div>
      <div className="clip-row clip-actions">
        <button
          type="button"
          onClick={() => {
            previewEndRef.current = range.end;
            markProgrammaticSeek();
            player.currentTime = range.start;
            player.play().catch((): undefined => undefined);
          }}
        >
          Önizle
        </button>
        <button
          type="button"
          className="clip-primary"
          disabled={!valid || sent}
          onClick={() => {
            postToParent(
              'clipRequest',
              clipRequestMessage(range, withCaptions && caption ? caption.id : null, sources)
            );
            setSent(true);
          }}
        >
          {sent ? 'İstendi' : 'Kırp ve indir'}
        </button>
        <button type="button" className="clip-close" aria-label="Klip modunu kapat" onClick={() => onRangeChange(null)}>
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.75}
            strokeLinecap="round" aria-hidden="true" focusable="false">
            <path d="M6 6l12 12M18 6L6 18" />
          </svg>
        </button>
      </div>
    </div>
  );
}

interface ClipButtonProps {
  onPress: () => void;
}

/** Scissors in the control bar; rendered only for signed-in active members. */
export function ClipButton({ onPress }: ClipButtonProps) {
  return (
    <button
      type="button"
      className="vds-button clip-button"
      aria-label="Klip kırp"
      title="Klip kırp"
      onClick={onPress}
    >
      <ClipIcon className="vds-icon" />
    </button>
  );
}
