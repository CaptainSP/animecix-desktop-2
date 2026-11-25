import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

type Handler = (event: unknown, ...args: unknown[]) => unknown;

vi.mock('electron', () => {
  const handlers = new Map<string, Handler>();
  return {
    ipcMain: {
      handle: vi.fn((channel: string, handler: Handler) => {
        if (handlers.has(channel)) throw new Error(`duplicate handler: ${channel}`);
        handlers.set(channel, handler);
      }),
      removeHandler: vi.fn((channel: string) => {
        handlers.delete(channel);
      }),
      __invoke: (channel: string, event: unknown, ...args: unknown[]) => handlers.get(channel)?.(event, ...args),
    },
    Notification: Object.assign(class {
      on(): void { /* stub */ }
      show(): void { /* stub */ }
    }, { isSupported: (): boolean => false }),
    shell: { showItemInFolder: vi.fn() },
  };
});

import { ipcMain, shell } from 'electron';
import {
  buildClipFileUrl,
  isValidClipId,
  parseClipDownloadRequest,
  reserveClipPath,
  sanitizeClipFileName,
  uniqueClipPath,
} from '../../src/clips/clip-download';
import { CLIP_CHANNELS, registerClipsIpc } from '../../src/clips/clips.ipc';

const ipc = ipcMain as unknown as {
  __invoke: (channel: string, event: unknown, ...args: unknown[]) => Promise<unknown>;
};

const CLIP_ID = 'a94a8fe5ccb19ba61c4c0873d391e987982fbbd3';

describe('clip-download helpers', () => {
  it('validates clip ids', () => {
    expect(isValidClipId(CLIP_ID)).toBe(true);
    expect(isValidClipId('../../etc/passwd')).toBe(false);
    expect(isValidClipId('abc')).toBe(false);
    expect(isValidClipId(42)).toBe(false);
  });

  it('sanitizes file names into one safe .mp4 name', () => {
    expect(sanitizeClipFileName('Frieren - 12. Bölüm - 12.31-12.58.mp4')).toBe(
      'Frieren - 12. Bölüm - 12.31-12.58.mp4'
    );
    expect(sanitizeClipFileName('../../evil/x')).toBe('evil x.mp4');
    expect(sanitizeClipFileName('a\\b:c*?"<>|')).toBe('a b c.mp4');
    expect(sanitizeClipFileName('...')).toBe('AnimeciX Klip.mp4');
    expect(sanitizeClipFileName(undefined)).toBe('AnimeciX Klip.mp4');
    expect(sanitizeClipFileName('CON')).toBe('AnimeciX Klip CON.mp4');
    expect(sanitizeClipFileName('x'.repeat(500)).length).toBeLessThanOrEqual(124);
  });

  it('parses only well-formed requests', () => {
    expect(parseClipDownloadRequest({ clipId: CLIP_ID, fileName: 'a/b' })).toEqual({
      clipId: CLIP_ID,
      fileName: 'a b.mp4',
    });
    expect(parseClipDownloadRequest({ clipId: 'x/y', fileName: 'a' })).toBeNull();
    expect(parseClipDownloadRequest(null)).toBeNull();
  });

  it('only ever builds the site API clip file URL', () => {
    expect(buildClipFileUrl('https://animecix.tv', CLIP_ID)).toBe(
      `https://animecix.tv/secure/clips/${CLIP_ID}/file`
    );
    expect(buildClipFileUrl('https://animecix.tv/some/path', CLIP_ID)).toBe(
      `https://animecix.tv/secure/clips/${CLIP_ID}/file`
    );
    expect(buildClipFileUrl('http://animecix.tv', CLIP_ID)).toBeNull();
    expect(buildClipFileUrl('https://animecix.tv', '../x')).toBeNull();
    expect(buildClipFileUrl('not a url', CLIP_ID)).toBeNull();
  });

  it('adds (2), (3) on name clashes and stays in the folder', async () => {
    const taken = new Set(['/d/Klip.mp4', '/d/Klip (2).mp4']);
    const result = await uniqueClipPath('/d', 'Klip', async (p) => taken.has(p));
    expect(result).toBe(path.join('/d', 'Klip (3).mp4'));
    const evil = await uniqueClipPath('/d', '../../Klip', async () => false);
    expect(path.dirname(evil)).toBe('/d');
  });

  it('never hands the same name (or one with a .part) to two running downloads', async () => {
    const reserved = new Set<string>();
    const onDisk = new Set(['/d/Klip (2).mp4.part']);
    const exists = async (p: string): Promise<boolean> => onDisk.has(p);
    const [a, b] = await Promise.all([
      reserveClipPath('/d', 'Klip', exists, reserved),
      reserveClipPath('/d', 'Klip', exists, reserved),
    ]);
    expect(a).not.toBe(b);
    expect([a, b].sort()).toEqual([path.join('/d', 'Klip (3).mp4'), path.join('/d', 'Klip.mp4')]);
  });
});

describe('clips:download handler', () => {
  let downloads: string;

  beforeEach(() => {
    downloads = mkdtempSync(path.join(os.tmpdir(), 'clips-'));
    registerClipsIpc({ siteUrl: 'https://animecix.tv', downloadsDir: () => downloads });
  });

  function makeEvent(response: Response | Error) {
    const fetch = vi.fn(async () => {
      if (response instanceof Error) throw response;
      return response;
    });
    const send = vi.fn();
    return { event: { sender: { session: { fetch }, send, isDestroyed: () => false } }, fetch, send };
  }

  it('downloads into Downloads/AnimeciX Klipler with the session', async () => {
    const { event, fetch } = makeEvent(new Response('clipbytes', { status: 200 }));
    const result = (await ipc.__invoke(CLIP_CHANNELS.DOWNLOAD, event, {
      clipId: CLIP_ID,
      fileName: 'Frieren - 12. Bölüm',
    })) as { ok: boolean; path: string };
    expect(result.ok).toBe(true);
    expect(fetch).toHaveBeenCalledWith(`https://animecix.tv/secure/clips/${CLIP_ID}/file`, expect.anything());
    expect(result.path).toBe(path.join(downloads, 'AnimeciX Klipler', 'Frieren - 12. Bölüm.mp4'));
    expect(readFileSync(result.path, 'utf8')).toBe('clipbytes');
    // no .part left behind
    expect(readdirSync(path.join(downloads, 'AnimeciX Klipler'))).toEqual(['Frieren - 12. Bölüm.mp4']);
  });

  it('shares one download when the same clip is asked twice at once', async () => {
    const { event, fetch } = makeEvent(new Response('clipbytes', { status: 200 }));
    const request = { clipId: CLIP_ID, fileName: 'Klip' };
    const [a, b] = (await Promise.all([
      ipc.__invoke(CLIP_CHANNELS.DOWNLOAD, event, request),
      ipc.__invoke(CLIP_CHANNELS.DOWNLOAD, event, request),
    ])) as { path: string }[];
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(a.path).toBe(b.path);
  });

  it('never fetches for an invalid id', async () => {
    const { event, fetch } = makeEvent(new Response('x'));
    const result = await ipc.__invoke(CLIP_CHANNELS.DOWNLOAD, event, { clipId: 'https://evil', fileName: 'a' });
    expect(result).toEqual({ ok: false, error: 'invalid' });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('maps HTTP errors', async () => {
    const notFound = makeEvent(new Response('', { status: 404 }));
    expect(await ipc.__invoke(CLIP_CHANNELS.DOWNLOAD, notFound.event, { clipId: CLIP_ID, fileName: 'a' })).toEqual({
      ok: false,
      error: 'not_found',
    });
    const forbidden = makeEvent(new Response('', { status: 403 }));
    expect(await ipc.__invoke(CLIP_CHANNELS.DOWNLOAD, forbidden.event, { clipId: CLIP_ID, fileName: 'a' })).toEqual({
      ok: false,
      error: 'forbidden',
    });
    const offline = makeEvent(new Error('net'));
    expect(await ipc.__invoke(CLIP_CHANNELS.DOWNLOAD, offline.event, { clipId: CLIP_ID, fileName: 'a' })).toEqual({
      ok: false,
      error: 'network',
    });
  });

  it('does not overwrite an existing clip', async () => {
    const dir = path.join(downloads, 'AnimeciX Klipler');
    const first = makeEvent(new Response('one'));
    await ipc.__invoke(CLIP_CHANNELS.DOWNLOAD, first.event, { clipId: CLIP_ID, fileName: 'Klip' });
    const second = makeEvent(new Response('two'));
    const result = (await ipc.__invoke(CLIP_CHANNELS.DOWNLOAD, second.event, {
      clipId: CLIP_ID,
      fileName: 'Klip',
    })) as { path: string };
    expect(result.path).toBe(path.join(dir, 'Klip (2).mp4'));
    expect(readFileSync(path.join(dir, 'Klip.mp4'), 'utf8')).toBe('one');
  });

  it('only reveals files it downloaded', async () => {
    const outside = path.join(downloads, 'other.txt');
    writeFileSync(outside, 'x');
    expect(await ipc.__invoke(CLIP_CHANNELS.SHOW_IN_FOLDER, {}, outside)).toBe(false);
    const { event } = makeEvent(new Response('bytes'));
    const result = (await ipc.__invoke(CLIP_CHANNELS.DOWNLOAD, event, { clipId: CLIP_ID, fileName: 'k' })) as {
      path: string;
    };
    expect(await ipc.__invoke(CLIP_CHANNELS.SHOW_IN_FOLDER, {}, result.path)).toBe(true);
    expect(shell.showItemInFolder).toHaveBeenCalledWith(result.path);
  });
});
