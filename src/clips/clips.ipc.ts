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
import { clipApiUrl, parseClipRenderRequest, parseSubtitlePayload, pickClipSource, sourceHeaderArgs, type VideoEncoder } from './clip-render';
import { FfmpegError, renderClipFile } from './clip-renderer';
import type { ClipDownloadResult, ClipRenderProgress, ClipRenderResult } from '../types/animecix-api';

export const CLIP_CHANNELS = {
  DOWNLOAD: 'clips:download',
  SHOW_IN_FOLDER: 'clips:showInFolder',
  PROGRESS: 'clips:progress',
  RENDER: 'clips:render',
  CANCEL_RENDER: 'clips:cancelRender',
  RENDER_PROGRESS: 'clips:renderProgress',
} as const;

/** Upload request budget (≤60 MB over a slow uplink). */
const UPLOAD_TIMEOUT_MS = 5 * 60 * 1000;
const API_TIMEOUT_MS = 30 * 1000;

/** Progress events at most this often per download. */
const PROGRESS_INTERVAL_MS = 250;


export interface ClipsIpcDeps {
  /** VITE_SITE_URL — the API lives on the site origin (`/secure/*`). */
  siteUrl: string;
  downloadsDir: () => string;
  /** Desktop render (CLIP_RENDER_MODE=desktop on the API). Absent → clips:render answers 'unavailable'. */
  render?: ClipRenderDeps;
}

export interface ClipRenderDeps {
  ffmpegPath: string;
  watermarkPath: string;
  tempDir: () => string;
  /** VITE_CDN_DOMAIN: source allowlist + Referer. */
  cdnDomain: string;
  /** Same UA header-rules.ts gives the CDN (FIREFOX_UA). */
  userAgent: string;
  platform: NodeJS.Platform;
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
  ipcMain.removeHandler(CLIP_CHANNELS.RENDER);
  ipcMain.removeHandler(CLIP_CHANNELS.CANCEL_RENDER);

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

  // --- desktop render --------------------------------------------------------

  /** Running renders by clip id; "İptal" aborts ffmpeg and the upload. */
  const renders = new Map<string, AbortController>();
  /** Hardware encoders that failed once stay off for this process. */
  const brokenEncoders = new Set<VideoEncoder>();

  ipcMain.handle(CLIP_CHANNELS.RENDER, async (event, input: unknown): Promise<ClipRenderResult> => {
    const request = parseClipRenderRequest(input);
    if (!request) return { ok: false, error: 'invalid' };
    if (!deps.render) return { ok: false, error: 'unavailable' };
    if (renders.has(request.clipId)) return { ok: false, error: 'busy' };
    const controller = new AbortController();
    renders.set(request.clipId, controller);
    try {
      return await renderAndUpload(event.sender, deps.render, request, controller.signal);
    } finally {
      renders.delete(request.clipId);
    }
  });

  ipcMain.handle(CLIP_CHANNELS.CANCEL_RENDER, (_event, clipId: unknown) => {
    const controller = typeof clipId === 'string' ? renders.get(clipId) : undefined;
    controller?.abort();
    return Boolean(controller);
  });

  async function renderAndUpload(
    sender: WebContents,
    render: ClipRenderDeps,
    request: NonNullable<ReturnType<typeof parseClipRenderRequest>>,
    signal: AbortSignal
  ): Promise<ClipRenderResult> {
    const emit = (progress: Omit<ClipRenderProgress, 'clipId'>) => {
      if (!sender.isDestroyed()) sender.send(CLIP_CHANNELS.RENDER_PROGRESS, { clipId: request.clipId, ...progress });
    };
    const source = pickClipSource(request.sources, render.cdnDomain);
    if (!source) return { ok: false, error: 'source' };
    const subtitleUrl = clipApiUrl(deps.siteUrl, request.clipId, 'subtitle');
    const stillUrl = clipApiUrl(deps.siteUrl, request.clipId, 'still');
    const uploadUrl = clipApiUrl(deps.siteUrl, request.clipId, 'upload');
    if (!subtitleUrl || !stillUrl || !uploadUrl) return { ok: false, error: 'invalid' };

    const apiHeaders = async (): Promise<Record<string, string>> => {
      // csrfProtection (double-submit): echo the site's XSRF-TOKEN cookie.
      const cookies = await sender.session.cookies.get({ url: deps.siteUrl, name: 'XSRF-TOKEN' }).catch((): Electron.Cookie[] => []);
      return {
        'X-Animecix-Client': 'desktop',
        'X-Clip-Upload-Token': request.uploadToken,
        ...(cookies[0]?.value ? { 'X-XSRF-TOKEN': cookies[0].value } : {}),
      };
    };

    emit({ phase: 'prepare', percent: 0 });
    let subtitle = null;
    try {
      const response = await sender.session.fetch(subtitleUrl, {
        headers: await apiHeaders(),
        signal: AbortSignal.any([signal, AbortSignal.timeout(API_TIMEOUT_MS)]),
      });
      if (response.status === 401 || response.status === 403) return { ok: false, error: 'forbidden', ...(await apiMessage(response)) };
      if (!response.ok) return { ok: false, error: 'http', status: response.status };
      const body = (await response.json().catch((): null => null)) as { subtitle?: unknown } | null;
      subtitle = parseSubtitlePayload(body?.subtitle);
    } catch {
      return signal.aborted ? { ok: false, error: 'cancelled' } : { ok: false, error: 'network' };
    }

    let output: Awaited<ReturnType<typeof renderClipFile>>;
    try {
      output = await renderClipFile({
        ffmpeg: render.ffmpegPath,
        tempRoot: render.tempDir(),
        url: source.url,
        start: request.start,
        duration: request.end - request.start,
        headerArgs: sourceHeaderArgs(render.cdnDomain, render.userAgent),
        subtitle,
        watermarkPath: render.watermarkPath,
        platform: render.platform,
        signal,
        brokenEncoders,
        onProgress: (percent) => emit({ phase: 'render', percent }),
      });
    } catch (err) {
      const reason = err instanceof FfmpegError ? err.reason : 'exit';
      console.error('[clip] render failed:', reason, err instanceof Error ? err.message.slice(0, 300) : err);
      if (reason === 'cancelled') return { ok: false, error: 'cancelled' };
      if (reason === 'timeout') return { ok: false, error: 'timeout' };
      return { ok: false, error: 'render' };
    }

    try {
      emit({ phase: 'upload', percent: 100 });
      const timeout = AbortSignal.any([signal, AbortSignal.timeout(UPLOAD_TIMEOUT_MS)]);
      if (output.stillPath) {
        // Non-fatal: a clip without a still is still a clip.
        try {
          const still = await fsp.readFile(output.stillPath);
          const r = await sender.session.fetch(stillUrl, {
            method: 'POST',
            headers: { ...(await apiHeaders()), 'Content-Type': 'image/webp' },
            body: still,
            signal: timeout,
          });
          if (!r.ok) console.warn('[clip] still upload failed with status', r.status);
        } catch (err) {
          if (signal.aborted) return { ok: false, error: 'cancelled' };
          console.warn('[clip] still upload failed:', err instanceof Error ? err.message : err);
        }
      }
      const data = await fsp.readFile(output.clipPath);
      let response: Response;
      try {
        response = await sender.session.fetch(uploadUrl, {
          method: 'POST',
          headers: { ...(await apiHeaders()), 'Content-Type': 'video/mp4' },
          body: data,
          signal: timeout,
        });
      } catch {
        return signal.aborted ? { ok: false, error: 'cancelled' } : { ok: false, error: 'network' };
      }
      if (!response.ok) {
        const message = await apiMessage(response);
        console.error('[clip] upload refused with status', response.status);
        return {
          ok: false,
          error: response.status === 401 || response.status === 403 ? 'forbidden' : 'upload',
          status: response.status,
          ...message,
        };
      }
      const body = (await response.json().catch((): null => null)) as { clip?: unknown } | null;

      // The rendered file IS the download: copy it next to the other clips.
      const dir = path.join(deps.downloadsDir(), CLIPS_FOLDER);
      await fsp.mkdir(dir, { recursive: true });
      const target = await reserveClipPath(dir, request.fileName || `AnimeciX Klip ${request.clipId.slice(0, 8)}`, exists, reserved);
      try {
        await fsp.copyFile(output.clipPath, target);
      } finally {
        reserved.delete(target);
      }
      written.add(target);
      emit({ phase: 'done', percent: 100 });
      if (Notification.isSupported()) {
        const notification = new Notification({ title: 'Klip hazır', body: path.basename(target) });
        notification.on('click', () => shell.showItemInFolder(target));
        notification.show();
      }
      console.log(`[clip] ${request.clipId} ${output.encoder} ${output.renderMs}ms ${data.length}B`);
      return { ok: true, path: target, fileName: path.basename(target), clip: body?.clip ?? null };
    } catch (err) {
      console.error('[clip] upload/copy failed:', err instanceof Error ? err.message : err);
      return signal.aborted ? { ok: false, error: 'cancelled' } : { ok: false, error: 'network' };
    } finally {
      await fsp.rm(output.dir, { recursive: true, force: true }).catch((): undefined => undefined); // non-fatal
    }
  }

  ipcMain.handle(CLIP_CHANNELS.SHOW_IN_FOLDER, (_event, filePath: unknown) => {
    if (typeof filePath !== 'string' || !written.has(filePath)) return false;
    shell.showItemInFolder(filePath);
    return true;
  });
}

/** The API's Turkish `message` (quota, validation), when it sent one. */
async function apiMessage(response: Response): Promise<{ message?: string }> {
  const body = (await response.json().catch((): null => null)) as { message?: unknown } | null;
  return typeof body?.message === 'string' ? { message: body.message.slice(0, 200) } : {};
}
