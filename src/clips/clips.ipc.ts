import { createWriteStream, promises as fsp } from 'node:fs';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream as NodeWebReadableStream } from 'node:stream/web';
import { ipcMain, Notification, shell, type WebContents } from 'electron';
import {
  CLIPS_FOLDER,
  MAX_CLIP_BYTES,
  buildClipFileUrl,
  buildClipInfoUrl,
  parseClipCdnUrl,
  parseClipDownloadRequest,
  reserveClipPath,
} from './clip-download';
import type { ClipDownloadResult } from '../types/animecix-api';

export const CLIP_CHANNELS = {
  DOWNLOAD: 'clips:download',
  SHOW_IN_FOLDER: 'clips:showInFolder',
  PROGRESS: 'clips:progress',
} as const;

/** Progress events at most this often per download. */
const PROGRESS_INTERVAL_MS = 250;


export interface ClipsIpcDeps {
  /** VITE_SITE_URL — the API lives on the site origin (`/secure/*`). */
  siteUrl: string;
  downloadsDir: () => string;
}

async function exists(candidate: string): Promise<boolean> {
  try {
    await fsp.access(candidate);
    return true;
  } catch {
    return false;
  }
}

/**
 * Clip downloads (UX-ROADMAP step 14). The site asks for a clip by id; the
 * main process asks the API (`/secure/clips/<id>`, window session so the login
 * cookie goes along) for the clip's public tau CDN URL and downloads that into
 * Downloads/AnimeciX Klipler/. When the API reports no URL (CDN host unknown)
 * it falls back to `/secure/clips/<id>/file`, which then streams the bytes.
 * The URL is taken from the API, never from the renderer, and is validated
 * (parseClipCdnUrl) because the mirror host rotates and cannot be pinned.
 * We read the JSON instead of following `/file`'s 302 so the target can be
 * checked before any request goes out. The renderer never supplies a URL or a path —
 * the main window blocks off-site navigation and has no will-download
 * handler, so this is the only way a clip reaches disk.
 */
export function registerClipsIpc(deps: ClipsIpcDeps): void {
  /** Paths this process wrote; "Klasörde göster" only reveals these. */
  const written = new Set<string>();
  /** Targets of downloads still running (see reserveClipPath). */
  const reserved = new Set<string>();
  /** Same clip asked again while it downloads: share the running download. */
  const inFlight = new Map<string, Promise<ClipDownloadResult>>();

  ipcMain.removeHandler(CLIP_CHANNELS.DOWNLOAD);
  ipcMain.removeHandler(CLIP_CHANNELS.SHOW_IN_FOLDER);

  ipcMain.handle(CLIP_CHANNELS.DOWNLOAD, async (event, input: unknown): Promise<ClipDownloadResult> => {
    const request = parseClipDownloadRequest(input);
    if (!request) return { ok: false, error: 'invalid' };
    const key = String(request.clipId);
    const running = inFlight.get(key);
    if (running) return running;
    const job = download(event.sender, request).finally(() => inFlight.delete(key));
    inFlight.set(key, job);
    return job;
  });

  async function download(
    sender: WebContents,
    request: NonNullable<ReturnType<typeof parseClipDownloadRequest>>
  ): Promise<ClipDownloadResult> {
    const fileUrl = buildClipFileUrl(deps.siteUrl, request.clipId);
    const infoUrl = buildClipInfoUrl(deps.siteUrl, request.clipId);
    if (!fileUrl || !infoUrl) return { ok: false, error: 'invalid' };

    let response: Response;
    try {
      response = await fetchClip(sender, request.clipId, infoUrl, fileUrl);
    } catch {
      return { ok: false, error: 'network' };
    }
    if (response.status === 404) return { ok: false, error: 'not_found' };
    if (response.status === 401 || response.status === 403) return { ok: false, error: 'forbidden' };
    if (!response.ok || !response.body) return { ok: false, error: 'http', status: response.status };

    const total = Number(response.headers.get('content-length')) || 0;
    if (total > MAX_CLIP_BYTES) return { ok: false, error: 'too_large' };

    const dir = path.join(deps.downloadsDir(), CLIPS_FOLDER);
    await fsp.mkdir(dir, { recursive: true });
    let target: string;
    try {
      target = await reserveClipPath(dir, request.fileName, exists, reserved);
    } catch (err) {
      console.error('[clip] no file name:', err);
      return { ok: false, error: 'network' };
    }
    const partial = target + '.part';

    let received = 0;
    let lastProgressAt = 0;
    const progress = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        received += chunk.length;
        if (received > MAX_CLIP_BYTES) {
          callback(new Error('clip too large'));
          return;
        }
        const now = Date.now();
        if (now - lastProgressAt >= PROGRESS_INTERVAL_MS && !sender.isDestroyed()) {
          lastProgressAt = now;
          sender.send(CLIP_CHANNELS.PROGRESS, { clipId: request.clipId, received, total });
        }
        callback(null, chunk);
      },
    });

    try {
      await pipeline(
        Readable.fromWeb(response.body as unknown as NodeWebReadableStream<Uint8Array>),
        progress,
        createWriteStream(partial)
      );
      await fsp.rename(partial, target);
    } catch (err) {
      await fsp.rm(partial, { force: true }).catch((): undefined => undefined); // non-fatal
      const tooLarge = err instanceof Error && err.message === 'clip too large';
      console.error('[clip] download failed:', tooLarge ? 'too large' : err);
      return { ok: false, error: tooLarge ? 'too_large' : 'network' };
    } finally {
      reserved.delete(target);
    }

    written.add(target);
    if (!sender.isDestroyed()) {
      sender.send(CLIP_CHANNELS.PROGRESS, { clipId: request.clipId, received, total: received, done: true });
    }
    if (Notification.isSupported()) {
      const notification = new Notification({ title: 'Klip indirildi', body: path.basename(target) });
      notification.on('click', () => shell.showItemInFolder(target));
      notification.show();
    }
    return { ok: true, path: target, fileName: path.basename(target) };
  }

  /**
   * CDN first; the API route when the clip has no usable public URL. A clip
   * the API refuses (404/403) is reported as such rather than retried.
   */
  async function fetchClip(
    sender: WebContents,
    clipId: string,
    infoUrl: string,
    fileUrl: string
  ): Promise<Response> {
    const apiHeaders = { 'X-Animecix-Client': 'desktop' };
    const info = await sender.session.fetch(infoUrl, { headers: apiHeaders });
    if (info.status === 401 || info.status === 403 || info.status === 404) return info;
    let cdnUrl: string | null = null;
    if (info.ok) {
      const body = (await info.json().catch((): null => null)) as { clip?: { url?: unknown } } | null;
      cdnUrl = parseClipCdnUrl(body?.clip?.url, clipId);
    }
    if (cdnUrl) {
      try {
        // Public object: no API header; a redirect off the validated URL is refused.
        const cdn = await sender.session.fetch(cdnUrl, { redirect: 'error' });
        if (cdn.ok && cdn.body) return cdn;
        console.warn('[clip] cdn download failed with status', cdn.status);
      } catch (err) {
        console.warn('[clip] cdn download failed:', err instanceof Error ? err.message : err);
      }
    }
    return sender.session.fetch(fileUrl, { headers: apiHeaders });
  }

  ipcMain.handle(CLIP_CHANNELS.SHOW_IN_FOLDER, (_event, filePath: unknown) => {
    if (typeof filePath !== 'string' || !written.has(filePath)) return false;
    shell.showItemInFolder(filePath);
    return true;
  });
}
