import { useEffect, useRef, useState } from 'react';
import { useMediaState } from '@vidstack/react';
import { DefaultMenuCheckbox } from '@vidstack/react/player/layouts/default';
import { postToParent } from '../hooks/useParentMessages';
import {
  CARD_VISIBLE_MS,
  MomentScheduler,
  readHintShown,
  writeHintShown,
  writeMomentPref,
  type MomentComment,
  type MomentSlot,
} from './momentComments';
import { blockedRanges } from './skipSegments';

interface MomentCommentsProps {
  items: MomentComment[];
  /** "Anlık yorumlar" setting on, and not live / group watch / offline. */
  active: boolean;
  meta: Record<string, unknown> | null;
  onDisable: () => void;
}

/**
 * Line icons for the card (24 px grid, 1.75 stroke, round caps, currentColor) —
 * the same drawing style as the site's reaction icons. No emoji glyphs: they
 * render differently on every platform.
 */
function LineIcon({ d, className, size = 14 }: { d: string; className?: string; size?: number }) {
  return (
    <svg
      className={className}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <path d={d} />
    </svg>
  );
}

const ICON_COMMENT = 'M5 5h14a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-7l-4.5 3.5V17H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2z';
const ICON_HEART = 'M12 20s-7.5-4.6-7.5-10A4.3 4.3 0 0 1 12 7.4 4.3 4.3 0 0 1 19.5 10c0 5.4-7.5 10-7.5 10z';
const ICON_CLOSE = 'M6 6l12 12M18 6L6 18';

/**
 * In-player moment comment cards (UX-ROADMAP step 16). Rendered inside the
 * player so they survive fullscreen. Bottom right, above the skip button; on
 * narrow screens CSS turns the card into a one-line chip.
 */
export function MomentComments({ items, active, meta, onDisable }: MomentCommentsProps) {
  const currentTime = useMediaState('currentTime');
  const seeking = useMediaState('seeking');
  const schedulerRef = useRef(new MomentScheduler());
  const [slot, setSlot] = useState<MomentSlot | null>(null);
  const [hovered, setHovered] = useState(false);
  const [hint, setHint] = useState(false);

  useEffect(() => {
    schedulerRef.current.setItems(items);
    setSlot(null);
  }, [items]);

  useEffect(() => {
    if (seeking) schedulerRef.current.noteSeek();
  }, [seeking]);

  const blocked = blockedRanges(meta);
  // Hidden inside OP/ED/recap — a card that started just before one goes too.
  const inBlocked = blocked.some((range) => currentTime >= range.from && currentTime < range.to);

  useEffect(() => {
    if (!active || slot || hint) return;
    const next = schedulerRef.current.next(currentTime, blockedRanges(meta));
    if (next) setSlot(next);
  }, [active, currentTime, meta, slot, hint]);

  // 6 s on screen; hovering holds it.
  useEffect(() => {
    if (!slot || hovered) return;
    const timer = window.setTimeout(() => setSlot(null), CARD_VISIBLE_MS);
    return () => clearTimeout(timer);
  }, [slot, hovered]);

  useEffect(() => {
    if (!active) {
      setSlot(null);
      setHint(false);
    }
  }, [active]);

  if (!active) return null;

  if (hint) {
    return (
      <div className="moment-card moment-hint" role="dialog" aria-label="Anlık yorumlar">
        <div className="moment-body">
          <span className="moment-text">Anlık yorumları kapatmak ister misin?</span>
        </div>
        <div className="moment-hint-actions">
          <button
            type="button"
            onClick={() => {
              setHint(false);
              onDisable();
            }}
          >
            Kapat
          </button>
          <button type="button" onClick={() => setHint(false)}>
            Hayır
          </button>
        </div>
      </div>
    );
  }

  if (!slot || inBlocked) return null;
  const { item, extra } = slot;

  return (
    <div
      className="moment-card"
      role="button"
      tabIndex={0}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onClick={() => postToParent('openMomentComment', { id: item.id })}
      onKeyDown={(event) => {
        if (event.key === 'Enter') postToParent('openMomentComment', { id: item.id });
      }}
    >
      {item.avatar ? (
        <img className="moment-avatar" src={item.avatar} alt="" referrerPolicy="no-referrer" />
      ) : (
        <span className="moment-avatar moment-avatar-initial">
          {(item.userName || '?').charAt(0).toUpperCase()}
        </span>
      )}
      <div className="moment-body">
        <span className="moment-user">{item.userName}</span>
        <span className="moment-text">
          <LineIcon className="moment-chip-icon" d={ICON_COMMENT} size={13} />{' '}
          {item.text}
        </span>
      </div>
      <span className="moment-likes" aria-label={`${item.likes} beğeni`}>
        <LineIcon className="moment-like-icon" d={ICON_HEART} size={12} /> {item.likes}
        {extra > 0 && <span className="moment-extra"> +{extra}</span>}
      </span>
      <button
        type="button"
        className="moment-close"
        aria-label="Kapat"
        onClick={(event) => {
          event.stopPropagation();
          const offerOff = schedulerRef.current.dismiss(item.id, readHintShown());
          setSlot(null);
          setHovered(false);
          if (offerOff) {
            writeHintShown();
            setHint(true);
          }
        }}
      >
        <LineIcon d={ICON_CLOSE} size={12} />
      </button>
    </div>
  );
}

interface MomentCommentsCheckboxProps {
  defaultChecked: boolean;
  onChange: (enabled: boolean) => void;
}

/** "Anlık yorumlar" switch in the settings menu (default on). */
export function MomentCommentsCheckbox({ defaultChecked, onChange }: MomentCommentsCheckboxProps) {
  return (
    <div className="vds-menu-item">
      <span className="vds-menu-item-icon vds-icon moment-menu-icon" aria-hidden="true">
        <LineIcon d={ICON_COMMENT} size={18} />
      </span>
      <div className="vds-menu-item-label">Anlık yorumlar</div>
      <DefaultMenuCheckbox
        label="Anlık yorumlar"
        defaultChecked={defaultChecked}
        onChange={(checked: boolean) => {
          writeMomentPref(checked);
          postToParent('momentCommentsToggle', { value: checked });
          onChange(checked);
        }}
      />
    </div>
  );
}
