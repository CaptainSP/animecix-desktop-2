import { useRef, useState } from 'react';
import { useMediaPlayer, useMediaState } from '@vidstack/react';
import { postToParent } from '../hooks/useParentMessages';
import { TIMELINE_REACTIONS, type ReactionsState, type TimelineReaction } from './timelineReactions';

const COLORS: Record<TimelineReaction, string> = {
  laugh: '#f5b301',
  cry: '#4da6ff',
  shock: '#c297ff',
  fire: '#ff7a45',
  skull: '#e6edf3',
};

/**
 * The site's `reaction-icon` drawings (24 px grid, 1.75 stroke, currentColor,
 * 14 % fill) for the five timeline reactions. Drawn SVG, never emoji glyphs.
 */
export function ReactionIcon({ name, size = 22 }: { name: TimelineReaction; size?: number }) {
  const fill = { fill: 'currentColor', fillOpacity: 0.14 };
  return (
    <svg
      className="tr-icon"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
      style={{ color: COLORS[name] }}
      aria-hidden="true"
      focusable="false"
    >
      {name === 'fire' && (
        <>
          <path {...fill} d="M12 3c.8 3.2 5.5 5.3 5.5 10.2a5.5 5.5 0 0 1-11 0c0-2.6 1.4-4.3 2.6-5.4.2 1.9 1.1 3 2.2 3.4C10.6 8.6 10.9 5.6 12 3z" />
          <path d="M12 20.5a2.3 2.3 0 0 1-2.3-2.3c0-1.5 1.2-2.4 2.3-3.5 1.1 1.1 2.3 2 2.3 3.5a2.3 2.3 0 0 1-2.3 2.3z" />
        </>
      )}
      {name === 'skull' && (
        <>
          <path {...fill} d="M5 11a7 7 0 0 1 14 0v3.2l-1.8 1.3V19H6.8v-3.5L5 14.2z" />
          <circle cx="9.2" cy="11.6" r="1.5" />
          <circle cx="14.8" cy="11.6" r="1.5" />
          <path d="M11.3 15.2 12 14l.7 1.2M10 19v-1.8M14 19v-1.8" />
        </>
      )}
      {(name === 'laugh' || name === 'cry' || name === 'shock') && <circle {...fill} cx="12" cy="12" r="9" />}
      {name === 'laugh' && (
        <>
          <path d="M7.5 10.2q1.5-1.6 3 0M13.5 10.2q1.5-1.6 3 0" />
          <path d="M7.8 13.4h8.4a4.2 4.2 0 0 1-8.4 0z" />
        </>
      )}
      {name === 'cry' && (
        <>
          <path d="M7.5 9.4q1.5 1.6 3 0M13.5 9.4q1.5 1.6 3 0" />
          <path
            fill="currentColor"
            fillOpacity={0.5}
            d="M8.6 12.2c-.9 1.4-1.2 2.1-1.2 2.6a1.2 1.2 0 0 0 2.4 0c0-.5-.3-1.2-1.2-2.6z"
          />
          <path d="M9.5 16.8q2.5-2.2 5 0" />
        </>
      )}
      {name === 'shock' && (
        <>
          <circle cx="9" cy="9.8" r="1.3" />
          <circle cx="15" cy="9.8" r="1.3" />
          <ellipse cx="12" cy="15.4" rx="1.9" ry="2.4" />
        </>
      )}
    </svg>
  );
}

interface TimelineReactionsBarProps {
  state: ReactionsState | null;
  /** Online, not live (the site also sends visible:false then). */
  active: boolean;
}

/**
 * "Bu ana tepki ver" inside the player's control bar, fullscreen only — the
 * site's strip under the player covers the normal view, so the two never show
 * at once. Lives in a layout slot, so it hides with the controls.
 */
export function TimelineReactionsBar({ state, active }: TimelineReactionsBarProps) {
  const player = useMediaPlayer();
  const fullscreen = useMediaState('fullscreen');
  const [popped, setPopped] = useState<{ id: TimelineReaction; n: number } | null>(null);
  const counter = useRef(0);
  const lastTap = useRef(0);

  if (!active || !state || !fullscreen) return null;

  const tap = (reaction: TimelineReaction) => {
    const now = Date.now();
    if (now - lastTap.current < 400) return;
    lastTap.current = now;
    if (state.signedIn) setPopped({ id: reaction, n: ++counter.current });
    postToParent('reactionTap', { reaction, time: Math.floor(player?.currentTime ?? 0) });
  };

  return (
    <div className="tr-bar" role="group" aria-label="Zaman çizgisi tepkileri">
      <span className="tr-here" aria-live="polite">
        {state.here ? (
          <>
            <ReactionIcon key={state.here.reaction} name={state.here.reaction} size={20} />
            <span className="tr-here-text">
              <strong>{state.here.count}</strong> kişi burada
            </span>
          </>
        ) : (
          <span className="tr-here-text tr-muted">{state.signedIn ? 'Bu ana tepki ver' : 'Tepki için giriş yap'}</span>
        )}
      </span>
      {TIMELINE_REACTIONS.map((o) => (
        <button
          key={o.id}
          type="button"
          className="tr-opt"
          title={state.signedIn ? o.label : 'Tepki vermek için giriş yap'}
          aria-label={o.label}
          onClick={(event) => {
            event.stopPropagation();
            tap(o.id);
          }}
        >
          <ReactionIcon name={o.id} />
          {popped?.id === o.id && (
            <span key={popped.n} className="tr-pop" aria-hidden="true">
              <ReactionIcon name={o.id} />
            </span>
          )}
        </button>
      ))}
    </div>
  );
}
