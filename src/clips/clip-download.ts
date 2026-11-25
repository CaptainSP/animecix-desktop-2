import path from 'node:path';

/**
 * Pure helpers for the desktop clip download (UX-ROADMAP step 14).
 * Kept free of Electron so they are unit tested in tests/clips/.
 */

/** Subfolder of the OS Downloads folder. */
export const CLIPS_FOLDER = 'AnimeciX Klipler';
/** A 60 s 720p clip is ~22 MB; anything far past that is not a clip. */
export const MAX_CLIP_BYTES = 200 * 1024 * 1024;
const MAX_FILE_NAME_LENGTH = 120;
const DEFAULT_FILE_NAME = 'AnimeciX Klip';
/** clip_key is a sha1 hex today; allow a little more but nothing path-like. */
const CLIP_ID_PATTERN = /^[A-Za-z0-9_-]{6,64}$/;
const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

export interface ClipDownloadRequest {
  clipId: string;
  fileName: string;
}

export function isValidClipId(value: unknown): value is string {
  return typeof value === 'string' && CLIP_ID_PATTERN.test(value);
}

/**
 * Turns whatever the site sent into a safe single file name ending in .mp4:
 * no separators, no control or reserved characters, no leading dots.
 */
export function sanitizeClipFileName(value: unknown): string {
  let name = typeof value === 'string' ? value : '';
  name = name.replace(/\.mp4$/i, '');
  // eslint-disable-next-line no-control-regex
  name = name.replace(/[\u0000-\u001f\u007f<>:"/\\|?*]/g, ' ');
  name = name.replace(/\s+/g, ' ').trim();
  name = name.replace(/^[.\s]+/, '').replace(/[.\s]+$/, '');
  if (name.length > MAX_FILE_NAME_LENGTH) name = name.slice(0, MAX_FILE_NAME_LENGTH).trim();
  if (!name || WINDOWS_RESERVED.test(name)) name = name ? `${DEFAULT_FILE_NAME} ${name}` : DEFAULT_FILE_NAME;
  return name + '.mp4';
}

export function parseClipDownloadRequest(input: unknown): ClipDownloadRequest | null {
  if (!input || typeof input !== 'object') return null;
  const { clipId, fileName } = input as Record<string, unknown>;
  if (!isValidClipId(clipId)) return null;
  return { clipId, fileName: sanitizeClipFileName(fileName) };
}

/**
 * The only URL the handler will ever download: the API's own clip file
 * route on the site origin. The renderer never supplies a URL.
 */
export function buildClipFileUrl(siteUrl: string, clipId: string): string | null {
  if (!isValidClipId(clipId)) return null;
  let base: URL;
  try {
    base = new URL(siteUrl);
  } catch {
    return null;
  }
  if (base.protocol !== 'https:' && base.hostname !== 'localhost') return null;
  return `${base.origin}/secure/clips/${encodeURIComponent(clipId)}/file`;
}

/** The clip's JSON status route (`GET /secure/clips/<id>`), same origin rules. */
export function buildClipInfoUrl(siteUrl: string, clipId: string): string | null {
  const fileUrl = buildClipFileUrl(siteUrl, clipId);
  return fileUrl ? fileUrl.slice(0, -'/file'.length) : null;
}

/**
 * Validates the public CDN URL the API reports for a ready clip (`clip.url`).
 * Clips live in tau's public video bucket and are served by tau's rotating
 * mirror domains, so the host cannot be pinned; instead the URL must be
 * https, carry no credentials, and point at exactly this clip's object
 * (`…/clips/<id>.mp4`). Anything else is ignored and the download falls back
 * to the API's `/file` route.
 */
export function parseClipCdnUrl(value: unknown, clipId: string): string | null {
  if (typeof value !== 'string' || !isValidClipId(clipId)) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.hash || url.search) return null;
  const host = url.hostname.toLowerCase();
  if (host === 'localhost' || !host.includes('.') || /^[\d.]+$/.test(host) || host.startsWith('[')) return null;
  if (!url.pathname.endsWith(`/clips/${clipId}.mp4`)) return null;
  return url.toString();
}

/**
 * `dir/name.mp4`, or `dir/name (2).mp4`, `(3)`… when taken. The result is
 * always directly inside `dir`.
 */
export async function uniqueClipPath(
  dir: string,
  fileName: string,
  exists: (candidate: string) => Promise<boolean>
): Promise<string> {
  const safe = sanitizeClipFileName(fileName);
  const stem = safe.slice(0, -'.mp4'.length);
  for (let n = 1; n < 1000; n++) {
    const name = n === 1 ? safe : `${stem} (${n}).mp4`;
    const candidate = path.join(dir, name);
    // sanitizeClipFileName strips separators; this is the belt to its braces.
    if (path.basename(candidate) !== name) throw new Error('clip path escaped its folder');
    if (!(await exists(candidate))) return candidate;
  }
  return path.join(dir, `${stem} (${Date.now()}).mp4`);
}

/** Attempts before giving up on finding a free name among concurrent downloads. */
const MAX_RESERVE_ATTEMPTS = 20;

/**
 * uniqueClipPath plus a reservation: two downloads with the same file name
 * running at once would otherwise both pick the same target (and `.part`)
 * and interleave into one corrupt file. The check-and-add happens after the
 * last await, so it is atomic on the main process's single thread. The caller
 * deletes the path from `reserved` when the download ends.
 */
export async function reserveClipPath(
  dir: string,
  fileName: string,
  exists: (candidate: string) => Promise<boolean>,
  reserved: Set<string>
): Promise<string> {
  const taken = async (candidate: string): Promise<boolean> =>
    reserved.has(candidate) || (await exists(candidate)) || (await exists(candidate + '.part'));
  for (let attempt = 0; attempt < MAX_RESERVE_ATTEMPTS; attempt++) {
    const candidate = await uniqueClipPath(dir, fileName, taken);
    if (!reserved.has(candidate)) {
      reserved.add(candidate);
      return candidate;
    }
  }
  throw new Error('no free clip file name');
}
