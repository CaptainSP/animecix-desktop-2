import { useEffect, useMemo, useState } from 'react';
import { useMediaPlayer, useMediaState } from '@vidstack/react';
import { markProgrammaticSeek } from './seekCollector';
import { placeSceneMarkers, sceneMarkerLabel, type PlacedMarker, type SceneMarker } from './sceneMarkers';
import { formatRewatchTime } from './rewatchMap';

/** Keeps the tooltip inside the player when a marker is near either end. */
const TIP_EDGE_PX = 70;

interface TrackBox {
  left: number;
  width: number;
  /** px from the player's bottom edge to the centre of the slider track. */
  centre: number;
}

/**
 * Where the Vidstack time slider's track sits inside the player. Measured
 * (not hard-coded) because the small and large default layouts differ.
 */
function measureTrack(root: HTMLElement): TrackBox | null {
  for (const slider of root.querySelectorAll<HTMLElement>('.vds-time-slider')) {
    const rect = slider.getBoundingClientRect();
    if (rect.width <= 0) continue;
    const track = slider.querySelector<HTMLElement>('.vds-slider-track');
    const trackRect = track?.getBoundingClientRect();
    const rootRect = root.getBoundingClientRect();
    const mid = trackRect && trackRect.height > 0 ? trackRect.top + trackRect.height / 2 : rect.top + rect.height / 2;
    return { left: rect.left - rootRect.left, width: rect.width, centre: rootRect.bottom - mid };
  }
  return null;
}

interface SceneMarkersOverlayProps {
  markers: SceneMarker[];
  /** Online, not live, not offline. Group watch arrives as an empty list. */
  active: boolean;
}

/**
 * Comment markers inside the seek bar (UX-ROADMAP step 12, phase 2). Sits on
 * the track itself, so it never overlaps the rewatch wave drawn above it.
 */
export function SceneMarkersOverlay({ markers, active }: SceneMarkersOverlayProps) {
  const player = useMediaPlayer();
  const controlsVisible = useMediaState('controlsVisible');
  const duration = useMediaState('duration');
  const [box, setBox] = useState<TrackBox | null>(null);
  const [hover, setHover] = useState<PlacedMarker | null>(null);
  const shown = active && markers.length > 0 && controlsVisible;

  useEffect(() => {
    const root = player?.el;
    if (!shown || !root) return;
    const update = () => setBox(measureTrack(root));
    update();
    const settle = window.setTimeout(update, 250);
    const observer = new ResizeObserver(update);
    observer.observe(root);
    return () => {
      clearTimeout(settle);
      observer.disconnect();
    };
  }, [player, shown]);

  useEffect(() => {
    if (!shown) setHover(null);
  }, [shown]);

  const width = box?.width ?? 0;
  const placed = useMemo(() => placeSceneMarkers(markers, duration, width), [markers, duration, width]);

  if (!shown || !box || placed.length === 0) return null;

  const seekTo = (marker: PlacedMarker) => {
    if (!player) return;
    markProgrammaticSeek();
    // A moment is easier to catch with a little run-up (same as the site's seek).
    player.currentTime = Math.max(0, marker.t - 2);
  };

  return (
    <div
      className="scene-markers"
      style={{ left: box.left, width: box.width, bottom: box.centre }}
    >
      {placed.map((marker) => {
        const tipAlign = marker.x < TIP_EDGE_PX ? 'start' : marker.x > box.width - TIP_EDGE_PX ? 'end' : 'center';
        const label = sceneMarkerLabel(marker.count);
        return (
          <button
            key={marker.t}
            type="button"
            className="scene-marker"
            style={{ left: marker.x, ['--w' as string]: String(0.55 + marker.weight * 0.45) }}
            aria-label={`${label} · ${formatRewatchTime(marker.t)}`}
            onMouseEnter={() => setHover(marker)}
            onMouseLeave={() => setHover((h) => (h === marker ? null : h))}
            onFocus={() => setHover(marker)}
            onBlur={() => setHover((h) => (h === marker ? null : h))}
            onPointerDown={(event) => event.stopPropagation()}
            onClick={(event) => {
              event.stopPropagation();
              seekTo(marker);
            }}
          >
            {hover === marker && (
              <span className={`scene-marker-tip scene-marker-tip-${tipAlign}`} role="tooltip">
                <strong>{label}</strong>
                <span>{formatRewatchTime(marker.t)}</span>
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}
