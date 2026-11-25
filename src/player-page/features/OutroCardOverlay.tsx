import { useEffect, useState } from 'react';
import { useMediaState } from '@vidstack/react';
import { postToParent } from '../hooks/useParentMessages';
import type { OutroCard, OutroChoice } from './outroCard';

interface OutroCardOverlayProps {
  card: OutroCard | null;
  /** Online, not live. Group watch arrives as `visible:false`. */
  active: boolean;
}

function choose(choice: OutroChoice) {
  postToParent('outroChoice', { choice });
}

/**
 * "Sonraki bölüm" card inside the player (UX-ROADMAP step 8, phase 2). Only
 * drawn in fullscreen — otherwise the site's own card over the iframe shows.
 * Top right, so it never covers "Endingi Atla" (bottom right).
 */
export function OutroCardOverlay({ card, active }: OutroCardOverlayProps) {
  const fullscreen = useMediaState('fullscreen');
  const [left, setLeft] = useState(0);

  useEffect(() => {
    if (!card || card.seconds <= 0) {
      setLeft(0);
      return;
    }
    setLeft(card.seconds);
    const timer = window.setInterval(() => setLeft((n) => (n > 0 ? n - 1 : 0)), 1000);
    return () => clearInterval(timer);
  }, [card]);

  if (!active || !card || !fullscreen) return null;

  const progress = card.seconds > 0 ? left / card.seconds : 0;

  return (
    <div className="outro-card" role="dialog" aria-label="Sonraki bölüm">
      <button type="button" className="outro-card-close" aria-label="Kapat" onClick={() => choose('close')}>
        <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true">
          <path d="M6 6l12 12M18 6L6 18" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" />
        </svg>
      </button>
      {card.nextLabel ? (
        <>
          <span className="outro-card-eyebrow">Sonraki bölüm</span>
          <span className="outro-card-title">{card.nextLabel}</span>
          {card.nextName && <span className="outro-card-name">{card.nextName}</span>}
          <div className="outro-card-actions">
            <button type="button" className="outro-card-next" onClick={() => choose('next')}>
              <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true">
                <path d="M7 5v14l11-7z" fill="currentColor" />
              </svg>
              <span>Oynat</span>
              {left > 0 && <span className="outro-card-count">{left}</span>}
              {card.seconds > 0 && (
                <span className="outro-card-bar" style={{ transform: `scaleX(${1 - progress})` }} aria-hidden="true" />
              )}
            </button>
            <button type="button" className="outro-card-stay" onClick={() => choose('stay')}>
              Jeneriği izle
            </button>
          </div>
        </>
      ) : (
        <>
          <span className="outro-card-eyebrow">Güncelsin</span>
          <span className="outro-card-title">
            {card.slotLabel ? `Yeni bölüm ${card.slotLabel}` : 'Yeni bölüm yakında'}
          </span>
        </>
      )}
    </div>
  );
}
