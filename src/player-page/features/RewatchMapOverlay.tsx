import { useEffect, useMemo, useState } from 'react';
import { useMediaPlayer, useMediaState } from '@vidstack/react';
import { markProgrammaticSeek } from './seekCollector';
import { buildRewatchPath, peakLabel, rewatchSpan, type RewatchMap } from './rewatchMap';

/** Wave height in px (contract: ~18 px). */
const WAVE_HEIGHT = 18;
/** Gap between the wave's baseline and the top of the time slider. */
const SLIDER_GAP = 2;
/** Keeps the tooltip inside the player when the peak is near either end. */
const TIP_EDGE_PX = 110;

interface SliderBox {
  left: number;
  width: number;
  bottom: number;
}

/**
 * Where the Vidstack time slider sits inside the player, in px. Measured
 * rather than hard-coded because the default layout swaps between its small
 * (phone) and large variants, which place the slider differently.
 */
function measureSlider(root: HTMLElement): SliderBox | null {
  const sliders = root.querySelectorAll<HTMLElement>('.vds-time-slider');
  for (const slider of sliders) {
    const rect = slider.getBoundingClientRect();
    if (rect.width <= 0) continue;
    const rootRect = root.getBoundingClientRect();
    return {
      left: rect.left - rootRect.left,
      width: rect.width,
      // The slider's hit box is taller than its track; the track is centred in
      // it, so the baseline goes ~3 px above the centre to hug the visible bar.
      bottom: rootRect.bottom - (rect.top + rect.height / 2) + SLIDER_GAP + 3,
    };
  }
  return null;
}

interface RewatchMapOverlayProps {
  map: RewatchMap | null;
  /** Online, not live, not offline. */
  active: boolean;
}

/** Rewatch wave above the seek bar (UX-ROADMAP step 13). */
export function RewatchMapOverlay({ map, active }: RewatchMapOverlayProps) {
  const player = useMediaPlayer();
  const controlsVisible = useMediaState('controlsVisible');
  const duration = useMediaState('duration');
  const [box, setBox] = useState<SliderBox | null>(null);
  const [tipOpen, setTipOpen] = useState(false);
  const shown = active && !!map && controlsVisible;

  useEffect(() => {
    const root = player?.el;
    if (!shown || !root) return;
    const update = () => setBox(measureSlider(root));
    update();
    // The controls fade in; measure again once the layout has settled.
    const settle = window.setTimeout(update, 250);
    const observer = new ResizeObserver(update);
    observer.observe(root);
    return () => {
      clearTimeout(settle);
      observer.disconnect();
    };
  }, [player, shown]);

  useEffect(() => {
    if (!shown) setTipOpen(false);
  }, [shown]);

  const span = map ? rewatchSpan(map, duration) : 0;
  const width = box?.width ?? 0;
  const path = useMemo(
    () => (map && width > 0 ? buildRewatchPath(map.values, map.bucketSeconds, span, width, WAVE_HEIGHT) : ''),
    [map, span, width]
  );

  if (!shown || !box || !path || !map) return null;

  const peak = map.peak && span > 0 && map.peak.t <= span ? map.peak : null;
  const peakX = peak ? (peak.t / span) * box.width : 0;
  const peakY = peak ? WAVE_HEIGHT - peak.value * WAVE_HEIGHT : 0;
  const label = peak ? peakLabel(peak.t) : '';
  const tipAlign =
    peakX < TIP_EDGE_PX ? 'start' : peakX > box.width - TIP_EDGE_PX ? 'end' : 'center';

  const seekToPeak = () => {
    if (!peak || !player) return;
    markProgrammaticSeek();
    player.currentTime = peak.t;
  };

  return (
    <div
      className="rewatch-map"
      style={{ left: box.left, width: box.width, bottom: box.bottom, height: WAVE_HEIGHT }}
    >
      <svg
        className="rewatch-map-wave"
        width={box.width}
        height={WAVE_HEIGHT}
        viewBox={`0 0 ${box.width} ${WAVE_HEIGHT}`}
        preserveAspectRatio="none"
        aria-hidden="true"
      >
        <path d={path} />
      </svg>
      {peak && (
        <button
          type="button"
          className="rewatch-map-peak"
          style={{ left: peakX, top: peakY }}
          aria-label={label}
          onMouseEnter={() => setTipOpen(true)}
          onMouseLeave={() => setTipOpen(false)}
          onFocus={() => setTipOpen(true)}
          onBlur={() => setTipOpen(false)}
          onClick={(event) => {
            event.stopPropagation();
            seekToPeak();
          }}
        >
          {tipOpen && (
            <span className={`rewatch-map-tip rewatch-map-tip-${tipAlign}`} role="tooltip">
              {label}
            </span>
          )}
        </button>
      )}
    </div>
  );
}
