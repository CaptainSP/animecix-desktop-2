/**
 * `features` handshake (UX-ROADMAP step 4): the player tells the parent once
 * per load which newer messages it understands, so the site can keep new UI
 * hidden for older desktop builds that would ignore it.
 *
 * Byte-identical in tau-website and animecix-v2 — see skipSegments.ts.
 */

/** Bumped when a message's shape changes incompatibly. */
export const PLAYER_FEATURES_VERSION = 1;

export interface PlayerFeatures {
  version: number;
  /** Labelled skip button + per-series opening auto-skip with undo. */
  smartSkip: boolean;
  /** OP/ED chapters on the seek bar. */
  chapters: boolean;
  /** Player answers `{action:'getPlayerTime'}` with `{action:'playerTime'}`. */
  playerTime: boolean;
  /** Player posts `{action:'seekBatch'}` (step 1). */
  seekBatch: boolean;
  /** "Sahneyi yorumla" + `{action:'captureFrame'}` → `{action:'sceneCaptured'}` (step 5). */
  sceneCapture: boolean;
  /** Accepts `{action:'momentComments'}`, overlays them in the player (step 16). */
  momentComments: boolean;
  /** Clip mode + `{action:'clipRequest'}` / `{action:'openClip'}` (step 14, desktop only). */
  clip: boolean;
  /** Accepts `{action:'rewatchMap'}`, draws the rewatch wave above the seek bar (step 13). */
  rewatchMap: boolean;
  /** Accepts `{action:'sceneMarkers'}`, draws comment markers inside the seek bar (step 12 phase 2). */
  sceneMarkers: boolean;
  /** Accepts `{action:'outroCard'}`, shows it in fullscreen, posts `outroChoice` (step 8 phase 2). */
  outroCard: boolean;
  /** Posts `{action:'outroStart'}` (ending start from the skip markers) for the site's outro card. */
  outroStart: boolean;
  /** Accepts `{action:'reactionsHere'}`, draws the reaction bar in fullscreen, posts `reactionTap`. */
  timelineReactions: boolean;
}

export interface FeatureContext {
  /** Desktop offline/library playback: canvas is tainted and nothing reports. */
  offline: boolean;
  live: boolean;
  /** Only the desktop player-page ships clip mode. */
  clipSupported: boolean;
}

export function buildFeatures(context: FeatureContext): PlayerFeatures {
  const online = !context.offline;
  return {
    version: PLAYER_FEATURES_VERSION,
    smartSkip: true,
    chapters: true,
    playerTime: true,
    seekBatch: online && !context.live,
    sceneCapture: online && !context.live,
    momentComments: online && !context.live,
    clip: context.clipSupported && online && !context.live,
    rewatchMap: online && !context.live,
    sceneMarkers: online && !context.live,
    outroCard: online && !context.live,
    outroStart: online && !context.live,
    timelineReactions: online && !context.live,
  };
}
