import path from 'node:path';

/**
 * Pure parts of the desktop clip render (UX-ROADMAP step 14, desktop mode):
 * request validation, source choice, the source allowlist and the ffmpeg
 * argument lists. Kept free of Electron and I/O so tests/clips/ covers them.
 *
 * The filter graph and encoder settings are ported 1:1 from
 * video-encoder-nestjs/src/clip/clip-command.ts (the server renderer that
 * stays behind CLIP_RENDER_MODE=server): input-side -ss on the remote MP4
 * (HTTP Range), ≤720p, burned-in subtitles shifted onto the episode clock,
 * watermark top right at 10% width / 70% opacity, H.264 + AAC, faststart.
 */

export const MIN_CLIP_SECONDS = 3;
export const MAX_CLIP_SECONDS = 60;
export const MAX_SOURCE_HEIGHT = 720;
/** Same ceiling animecix-js applies to `end` (6 h). */
export const MAX_CLIP_END_SECONDS = 6 * 60 * 60;
const MAX_SOURCES = 20;
const MAX_URL_LENGTH = 2048;
const CLIP_ID_PATTERN = /^[a-f0-9]{40}$/;
const UPLOAD_TOKEN_PATTERN = /^[a-f0-9]{64}$/;

/** tau's R2 host (also hardcoded in network/header-rules.ts and tau-backend). */
export const R2_SOURCE_DOMAIN = 'irtau1.online';

export interface ClipSource {
  label: string;
  url: string;
}

export interface ClipRenderRequest {
  clipId: string;
  uploadToken: string;
  start: number;
  end: number;
  sources: ClipSource[];
  fileName: string;
}

function isInternalHost(host: string): boolean {
  const h = host.toLowerCase().replace(/\.$/, '');
  if (!h || h.startsWith('[') || h.includes(':')) return true; // IPv6 literal
  if (/^\d+(\.\d+){0,3}$/.test(h) || /^0x[0-9a-f]+$/i.test(h)) return true; // IPv4 forms
  if (!h.includes('.')) return true;
  return /(^|\.)(localhost|local|internal|lan|home|intranet|corp)$/.test(h);
}

function hostIs(host: string, domain: string): boolean {
  return !!domain && (host === domain || host.endsWith('.' + domain));
}

/**
 * Sources ffmpeg may read: https only, no credentials, default port, a public
 * host, and either the tau CDN (VITE_CDN_DOMAIN), tau's R2 host, or the B2
 * bucket path tau's rotating mirror domains serve (`/file/tau-video/…`; the
 * mirror hosts themselves rotate and cannot be pinned — same rule as the
 * server encoder).
 */
export function isAllowedClipSourceUrl(raw: unknown, cdnDomain: string): boolean {
  if (typeof raw !== 'string' || raw.length > MAX_URL_LENGTH) return false;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  if (url.protocol !== 'https:' || url.username || url.password) return false;
  if (url.port && url.port !== '443') return false;
  const host = url.hostname.toLowerCase();
  if (isInternalHost(host)) return false;
  if (hostIs(host, cdnDomain.toLowerCase()) || hostIs(host, R2_SOURCE_DOMAIN)) return true;
  return url.pathname.startsWith('/file/tau-video/');
}

function sourceHeight(label: string): number {
  return parseInt(label.replace(/\D+/g, ' ').trim().split(' ')[0], 10);
}

/**
 * Highest quality at or below 720p from whatever list the player has; if
 * every source is above 720p, the lowest one (ffmpeg scales it down). No
 * fixed quality ladder is assumed (same rule as animecix-js pickClipSource).
 */
export function pickClipSource(sources: ClipSource[], cdnDomain: string): ClipSource | null {
  const parsed = sources
    .filter((s) => isAllowedClipSourceUrl(s.url, cdnDomain))
    .map((s) => ({ ...s, height: sourceHeight(s.label) }))
    .filter((s) => Number.isFinite(s.height) && s.height > 0);
  if (parsed.length === 0) return null;
  const under = parsed.filter((s) => s.height <= MAX_SOURCE_HEIGHT).sort((a, b) => b.height - a.height);
  const pick = under[0] || parsed.sort((a, b) => a.height - b.height)[0];
  return { label: pick.label, url: pick.url };
}

/** Validates what the site sent over IPC. Sources are filtered later by host. */
export function parseClipRenderRequest(input: unknown): ClipRenderRequest | null {
  if (!input || typeof input !== 'object') return null;
  const o = input as Record<string, unknown>;
  if (typeof o.clipId !== 'string' || !CLIP_ID_PATTERN.test(o.clipId)) return null;
  if (typeof o.uploadToken !== 'string' || !UPLOAD_TOKEN_PATTERN.test(o.uploadToken)) return null;
  const start = Number(o.start);
  const end = Number(o.end);
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end > MAX_CLIP_END_SECONDS) return null;
  if (end - start < MIN_CLIP_SECONDS || end - start > MAX_CLIP_SECONDS) return null;
  if (!Array.isArray(o.sources)) return null;
  const sources: ClipSource[] = [];
  for (const s of o.sources.slice(0, MAX_SOURCES)) {
    if (!s || typeof s !== 'object') continue;
    const { label, url } = s as Record<string, unknown>;
    if (typeof label === 'string' && typeof url === 'string' && url.length <= MAX_URL_LENGTH) {
      sources.push({ label: label.slice(0, 40), url });
    }
  }
  if (sources.length === 0) return null;
  return {
    clipId: o.clipId,
    uploadToken: o.uploadToken,
    start,
    end,
    sources,
    fileName: typeof o.fileName === 'string' ? o.fileName : '',
  };
}

export type SubtitleFormat = 'ass' | 'srt' | 'vtt';

export function parseSubtitlePayload(value: unknown): { format: SubtitleFormat; text: string } | null {
  if (!value || typeof value !== 'object') return null;
  const { format, text } = value as Record<string, unknown>;
  if ((format !== 'ass' && format !== 'srt' && format !== 'vtt') || typeof text !== 'string' || !text.trim()) {
    return null;
  }
  return { format, text };
}

/**
 * Source request headers: the tau CDN authorizes /file/* by Referer + UA
 * (network/header-rules.ts sets the same values for the player). ffmpeg runs
 * outside Chromium, so the webRequest rewrite never sees its requests.
 */
export function sourceHeaderArgs(cdnDomain: string, userAgent: string): string[] {
  return ['-user_agent', userAgent, '-headers', `Referer: https://${cdnDomain}/\r\n`];
}

export type VideoEncoder = 'h264_videotoolbox' | 'h264_nvenc' | 'libx264';

/** Hardware first where ffmpeg-static ships one, libx264 veryfast always last. */
export function encoderChain(platform: NodeJS.Platform): VideoEncoder[] {
  if (platform === 'darwin') return ['h264_videotoolbox', 'libx264'];
  if (platform === 'win32') return ['h264_nvenc', 'libx264'];
  return ['libx264'];
}

/** stderr signs that a hardware encoder failed (not the source/network). */
export function isHardwareEncoderFailure(message: unknown): boolean {
  return /nvenc|cuda|OpenEncodeSessionEx|No capable devices|No NVENC capable|libnvidia|nvcuda|videotoolbox|VTCompressionSession|Error initializing output stream|Could not open encoder|Error while opening encoder/i.test(
    String(message || '')
  );
}

/**
 * Filter graph (from the server encoder; `main_w` instead of its `rw`, which
 * scale2ref in ffmpeg 4.4–6 does not know — the server graph failed there):
 *   [0:v] scale ≤720 → setpts +S → subtitles → setpts back to 0   [base]
 *   [1:v] logo scaled to 10% of the video width, 70% opacity, top right
 * `subtitleFile` is a bare file name in ffmpeg's cwd (the temp dir), so no
 * Windows drive letter or backslash ever has to be escaped inside the graph.
 */
export function buildFilterGraph(start: number, subtitleFile?: string, withWatermark = false): string {
  const chain = [`scale=-2:'min(720,ih)'`];
  if (subtitleFile) {
    if (!/^[A-Za-z0-9._-]+$/.test(subtitleFile)) throw new Error('subtitle file must be a bare name');
    chain.push(`setpts=PTS+${start}/TB`, `subtitles='${subtitleFile}'`, 'setpts=PTS-STARTPTS');
  }
  const video = `[0:v]${chain.join(',')}[base]`;
  if (!withWatermark) return `${video};[base]format=yuv420p[vout]`;
  return [
    video,
    `[1:v][base]scale2ref=w='main_w*0.10':h='ow/a'[wm][main]`,
    `[wm]format=rgba,colorchannelmixer=aa=0.7[wma]`,
    `[main][wma]overlay=x='W-w-W*0.02':y='H*0.02',format=yuv420p[vout]`,
  ].join(';');
}

/** Network read timeout for the remote source, in microseconds (ffmpeg unit). */
const SOURCE_RW_TIMEOUT_US = 30 * 1000 * 1000;

export interface RenderArgsInput {
  url: string;
  start: number;
  duration: number;
  /** Bare output name in the temp dir (cwd). */
  output: string;
  encoder: VideoEncoder;
  headerArgs: string[];
  subtitleFile?: string;
  watermarkPath?: string;
}

export function buildRenderArgs(input: RenderArgsInput): string[] {
  // protocol_whitelist applies to the source input (and any redirect it
  // follows): no file:, http:, data:, concat: etc. reachable from the URL.
  const args = [
    '-hide_banner', '-loglevel', 'error', '-nostats', '-progress', 'pipe:1', '-y',
    '-protocol_whitelist', 'https,tls,tcp',
    '-rw_timeout', String(SOURCE_RW_TIMEOUT_US),
    ...input.headerArgs,
    '-ss', String(input.start), '-i', input.url,
  ];
  if (input.watermarkPath) args.push('-i', input.watermarkPath);
  args.push(
    '-t', String(input.duration),
    '-filter_complex', buildFilterGraph(input.start, input.subtitleFile, Boolean(input.watermarkPath)),
    '-map', '[vout]',
    '-map', '0:a:0?',
  );
  const rate = ['-b:v', '3M', '-maxrate', '3M', '-bufsize', '6M'];
  if (input.encoder === 'h264_nvenc') args.push('-c:v', 'h264_nvenc', '-preset', 'p4', ...rate);
  else if (input.encoder === 'h264_videotoolbox') args.push('-c:v', 'h264_videotoolbox', ...rate);
  else args.push('-c:v', 'libx264', '-preset', 'veryfast', ...rate);
  args.push('-c:a', 'aac', '-b:a', '128k', '-ac', '2', '-movflags', '+faststart', input.output);
  return args;
}

/** One webp still from the finished clip, at min(2, D/2) seconds (server parity). */
export function buildStillArgs(clipFile: string, duration: number, output: string): string[] {
  const at = Math.min(2, duration / 2);
  return [
    '-hide_banner', '-loglevel', 'error', '-y',
    '-ss', String(at), '-i', clipFile,
    '-frames:v', '1', '-vf', "scale='min(1280,iw)':-2", '-c:v', 'libwebp', '-quality', '80',
    output,
  ];
}

/**
 * Latest output position from `-progress pipe:1` text (out_time_us, or the
 * misnamed out_time_ms which is also microseconds), in seconds; null if none.
 */
export function parseProgressSeconds(text: string): number | null {
  let last: number | null = null;
  const re = /^out_time_(?:us|ms)=(\d+)\s*$/gm;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) last = Number(m[1]) / 1_000_000;
  return last;
}

/** Render progress 0..100 (never 100 before ffmpeg exits). */
export function progressPercent(seconds: number, duration: number): number {
  if (!Number.isFinite(seconds) || duration <= 0) return 0;
  return Math.max(0, Math.min(99, Math.floor((seconds / duration) * 100)));
}

export interface FfmpegLocation {
  isPackaged: boolean;
  resourcesPath: string;
  appPath: string;
  platform: NodeJS.Platform;
}

/**
 * Packaged: <resources>/ffmpeg/ffmpeg[.exe] (copied per arch by forge's
 * afterCopyExtraResources hook, outside app.asar so it can be spawned).
 * Dev: the binary ffmpeg-static downloaded for this machine.
 */
export function ffmpegPath(loc: FfmpegLocation): string {
  const exe = loc.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg';
  return loc.isPackaged
    ? path.join(loc.resourcesPath, 'ffmpeg', exe)
    : path.join(loc.appPath, 'node_modules', 'ffmpeg-static', exe);
}

export function watermarkPath(loc: Omit<FfmpegLocation, 'platform'>): string {
  return loc.isPackaged
    ? path.join(loc.resourcesPath, 'clip-watermark.png')
    : path.join(loc.appPath, 'assets', 'clip-watermark.png');
}

/**
 * Site API routes of a pending desktop render (same origin rules as
 * buildClipFileUrl: https, or localhost in dev).
 */
export function clipApiUrl(siteUrl: string, clipId: string, action: 'subtitle' | 'still' | 'upload'): string | null {
  if (!CLIP_ID_PATTERN.test(clipId)) return null;
  let base: URL;
  try {
    base = new URL(siteUrl);
  } catch {
    return null;
  }
  if (base.protocol !== 'https:' && base.hostname !== 'localhost') return null;
  return `${base.origin}/secure/clips/${clipId}/${action}`;
}
