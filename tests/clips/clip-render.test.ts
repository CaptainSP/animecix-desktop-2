import { chmodSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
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

import { ipcMain } from 'electron';
import {
  buildFilterGraph,
  buildRenderArgs,
  buildStillArgs,
  clipApiUrl,
  encoderChain,
  ffmpegPath,
  isAllowedClipSourceUrl,
  isHardwareEncoderFailure,
  parseClipRenderRequest,
  parseProgressSeconds,
  parseSubtitlePayload,
  pickClipSource,
  progressPercent,
  sourceHeaderArgs,
  watermarkPath,
} from '../../src/clips/clip-render';
import { CLIP_CHANNELS, registerClipsIpc } from '../../src/clips/clips.ipc';
import { windowsFontsConf } from '../../src/clips/clip-renderer';

const ipc = ipcMain as unknown as {
  __invoke: (channel: string, event: unknown, ...args: unknown[]) => Promise<unknown>;
};

const CDN = 'tau-video.xyz';
const CLIP_ID = 'a94a8fe5ccb19ba61c4c0873d391e987982fbbd3';
const TOKEN = 'f'.repeat(64);
const SRC = (label: string, host = `cdn4.${CDN}`) => ({ label, url: `https://${host}/file/tau-video/x/${label}.mp4` });
const EVIL = (label: string) => ({ label, url: `https://evil.example/videos/${label}.mp4` });

describe('clip-render: sources', () => {
  it('allows only https tau CDN, R2 or the tau-video bucket path', () => {
    expect(isAllowedClipSourceUrl(`https://${CDN}/file/tau-video/a.mp4`, CDN)).toBe(true);
    expect(isAllowedClipSourceUrl(`https://cdn4.${CDN}/anything.mp4`, CDN)).toBe(true);
    expect(isAllowedClipSourceUrl('https://irtau1.online/v/a.mp4', CDN)).toBe(true);
    expect(isAllowedClipSourceUrl('https://new-mirror.one/file/tau-video/a.mp4', CDN)).toBe(true);
    expect(isAllowedClipSourceUrl('https://new-mirror.one/other/a.mp4', CDN)).toBe(false);
    expect(isAllowedClipSourceUrl(`http://${CDN}/file/tau-video/a.mp4`, CDN)).toBe(false);
    expect(isAllowedClipSourceUrl(`https://u:p@${CDN}/file/tau-video/a.mp4`, CDN)).toBe(false);
    expect(isAllowedClipSourceUrl(`https://${CDN}:8443/file/tau-video/a.mp4`, CDN)).toBe(false);
    expect(isAllowedClipSourceUrl('https://169.254.169.254/file/tau-video/a.mp4', CDN)).toBe(false);
    expect(isAllowedClipSourceUrl('https://localhost/file/tau-video/a.mp4', CDN)).toBe(false);
    expect(isAllowedClipSourceUrl('https://x.internal/file/tau-video/a.mp4', CDN)).toBe(false);
    expect(isAllowedClipSourceUrl(`https://evil${CDN}/a.mp4`, CDN)).toBe(false);
    expect(isAllowedClipSourceUrl('file:///etc/passwd', CDN)).toBe(false);
    expect(isAllowedClipSourceUrl(42, CDN)).toBe(false);
  });

  it('picks the best source at or below 720p from whatever list exists', () => {
    expect(pickClipSource([SRC('1080p'), SRC('720p'), SRC('480p')], CDN)?.label).toBe('720p');
    expect(pickClipSource([SRC('1080p'), SRC('540p'), SRC('360p')], CDN)?.label).toBe('540p');
    expect(pickClipSource([SRC('2160p'), SRC('1080p')], CDN)?.label).toBe('1080p');
    expect(pickClipSource([EVIL('720p'), SRC('480p')], CDN)?.label).toBe('480p');
    expect(pickClipSource([{ label: 'Auto', url: SRC('x').url }], CDN)).toBeNull();
    expect(pickClipSource([], CDN)).toBeNull();
  });

  it('parses only well-formed render requests', () => {
    const ok = { clipId: CLIP_ID, uploadToken: TOKEN, start: 10, end: 20, sources: [SRC('720p')], fileName: 'K' };
    expect(parseClipRenderRequest(ok)).toEqual(ok);
    expect(parseClipRenderRequest({ ...ok, clipId: '../x' })).toBeNull();
    expect(parseClipRenderRequest({ ...ok, uploadToken: 'abc' })).toBeNull();
    expect(parseClipRenderRequest({ ...ok, end: 12 })).toBeNull();
    expect(parseClipRenderRequest({ ...ok, end: 71 })).toBeNull();
    expect(parseClipRenderRequest({ ...ok, start: 1.5 })).toBeNull();
    expect(parseClipRenderRequest({ ...ok, sources: [] })).toBeNull();
    expect(parseClipRenderRequest({ ...ok, sources: 'x' })).toBeNull();
    expect(parseClipRenderRequest(null)).toBeNull();
  });

  it('parses the subtitle payload', () => {
    expect(parseSubtitlePayload({ format: 'ass', text: '[Script Info]' })).toEqual({ format: 'ass', text: '[Script Info]' });
    expect(parseSubtitlePayload({ format: 'txt', text: 'x' })).toBeNull();
    expect(parseSubtitlePayload({ format: 'srt', text: '  ' })).toBeNull();
    expect(parseSubtitlePayload(null)).toBeNull();
  });
});

describe('clip-render: ffmpeg arguments', () => {
  it('ports the server filter graph (subtitle shift, watermark 10%/70% top right)', () => {
    expect(buildFilterGraph(5)).toBe("[0:v]scale=-2:'min(720,ih)'[base];[base]format=yuv420p[vout]");
    const full = buildFilterGraph(125, 'sub.ass', true);
    expect(full).toContain("setpts=PTS+125/TB,subtitles='sub.ass',setpts=PTS-STARTPTS");
    expect(full).toContain("scale2ref=w='main_w*0.10':h='ow/a'");
    expect(full).toContain('colorchannelmixer=aa=0.7');
    expect(full).toContain("overlay=x='W-w-W*0.02':y='H*0.02'");
    expect(() => buildFilterGraph(1, "x';movie=/etc/passwd")).toThrow();
  });

  it('builds a shell-free argument list with the protocol whitelist and CDN headers', () => {
    const headers = sourceHeaderArgs(CDN, 'UA/1');
    expect(headers).toEqual(['-user_agent', 'UA/1', '-headers', `Referer: https://${CDN}/\r\n`]);
    const url = SRC('720p').url;
    const args = buildRenderArgs({
      url,
      start: 100,
      duration: 12,
      output: 'clip.mp4',
      encoder: 'h264_videotoolbox',
      headerArgs: headers,
      subtitleFile: 'sub.srt',
      watermarkPath: '/w.png',
    });
    const at = (flag: string) => args[args.indexOf(flag) + 1];
    expect(at('-protocol_whitelist')).toBe('https,tls,tcp');
    expect(args.indexOf('-protocol_whitelist')).toBeLessThan(args.indexOf('-i'));
    expect(args.indexOf('-headers')).toBeLessThan(args.indexOf('-i'));
    expect(at('-ss')).toBe('100');
    expect(at('-i')).toBe(url);
    expect(at('-t')).toBe('12');
    expect(at('-c:v')).toBe('h264_videotoolbox');
    expect(at('-c:a')).toBe('aac');
    expect(at('-movflags')).toBe('+faststart');
    expect(at('-progress')).toBe('pipe:1');
    expect(args[args.length - 1]).toBe('clip.mp4');
    expect(args.filter((a) => a === '-i')).toHaveLength(2);
    const x264 = buildRenderArgs({ url, start: 0, duration: 5, output: 'clip.mp4', encoder: 'libx264', headerArgs: [] });
    expect(x264[x264.indexOf('-preset') + 1]).toBe('veryfast');
    expect(x264.filter((a) => a === '-i')).toHaveLength(1);
    expect(buildStillArgs('clip.mp4', 3, 'still.webp')).toContain('libwebp');
    expect(buildStillArgs('clip.mp4', 3, 'still.webp')[buildStillArgs('clip.mp4', 3, 'still.webp').indexOf('-ss') + 1]).toBe('1.5');
  });

  it('chooses hardware first per platform and recognises hardware failures', () => {
    expect(encoderChain('darwin')).toEqual(['h264_videotoolbox', 'libx264']);
    expect(encoderChain('win32')).toEqual(['h264_nvenc', 'libx264']);
    expect(encoderChain('linux')).toEqual(['libx264']);
    expect(isHardwareEncoderFailure('No NVENC capable devices found')).toBe(true);
    expect(isHardwareEncoderFailure('Error while opening encoder for output stream')).toBe(true);
    expect(isHardwareEncoderFailure('Connection reset by peer')).toBe(false);
  });

  it('gives Windows fontconfig the system font folder and an escaped cache dir', () => {
    const conf = windowsFontsConf('C:\\Temp\\a&b');
    expect(conf).toContain('<dir>WINDOWSFONTDIR</dir>');
    expect(conf).toContain('<cachedir>C:\\Temp\\a&amp;b</cachedir>');
  });

  it('reads -progress output', () => {
    expect(parseProgressSeconds('frame=1\nout_time_us=1500000\nout_time_ms=2500000\nprogress=continue\n')).toBe(2.5);
    expect(parseProgressSeconds('frame=1\n')).toBeNull();
    expect(progressPercent(5, 10)).toBe(50);
    expect(progressPercent(12, 10)).toBe(99);
    expect(progressPercent(NaN, 10)).toBe(0);
  });

  it('resolves ffmpeg and the watermark outside app.asar when packaged', () => {
    const loc = { isPackaged: true, resourcesPath: '/R', appPath: '/A/app.asar', platform: 'win32' as const };
    expect(ffmpegPath(loc)).toBe(path.join('/R', 'ffmpeg', 'ffmpeg.exe'));
    expect(ffmpegPath({ ...loc, isPackaged: false, appPath: '/A', platform: 'darwin' })).toBe(
      path.join('/A', 'node_modules', 'ffmpeg-static', 'ffmpeg')
    );
    expect(watermarkPath(loc)).toBe(path.join('/R', 'clip-watermark.png'));
  });

  it('builds the pending-render API routes on the site origin only', () => {
    expect(clipApiUrl('https://animecix.tv/x', CLIP_ID, 'upload')).toBe(`https://animecix.tv/secure/clips/${CLIP_ID}/upload`);
    expect(clipApiUrl('http://localhost:4200', CLIP_ID, 'still')).toBe(`http://localhost:4200/secure/clips/${CLIP_ID}/still`);
    expect(clipApiUrl('http://animecix.tv', CLIP_ID, 'upload')).toBeNull();
    expect(clipApiUrl('https://animecix.tv', '../x', 'upload')).toBeNull();
  });
});

/**
 * clips:render end to end with a fake ffmpeg (a node script that writes the
 * requested output into its cwd and reports progress). The real binary is
 * exercised by the manual end-to-end run documented in STATUS.
 */
describe.skipIf(process.platform === 'win32')('clips:render handler', () => {
  let downloads: string;
  let temp: string;
  let fakeFfmpeg: string;
  let argsLog: string;

  beforeEach(() => {
    downloads = mkdtempSync(path.join(os.tmpdir(), 'clips-dl-'));
    temp = mkdtempSync(path.join(os.tmpdir(), 'clips-tmp-'));
    const bin = mkdtempSync(path.join(os.tmpdir(), 'clips-bin-'));
    argsLog = path.join(bin, 'args.log');
    fakeFfmpeg = path.join(bin, 'ffmpeg');
    writeFileSync(
      fakeFfmpeg,
      `#!${process.execPath}
const fs = require('fs');
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(argsLog)}, JSON.stringify({ cwd: process.cwd(), args }) + '\\n');
const out = args[args.length - 1];
if (process.env.FAKE_FFMPEG_FAIL && !out.endsWith('.webp')) { process.stderr.write(process.env.FAKE_FFMPEG_FAIL); process.exit(1); }
process.stdout.write('out_time_us=5000000\\nprogress=continue\\n');
fs.writeFileSync(out, out.endsWith('.webp') ? 'webpbytes' : 'mp4bytes');
`
    );
    chmodSync(fakeFfmpeg, 0o755);
    delete process.env.FAKE_FFMPEG_FAIL;
    registerClipsIpc({
      siteUrl: 'https://animecix.tv',
      downloadsDir: () => downloads,
      render: {
        ffmpegPath: fakeFfmpeg,
        watermarkPath: path.join(bin, 'missing.png'),
        tempDir: () => temp,
        cdnDomain: CDN,
        userAgent: 'UA/1',
        platform: 'linux',
      },
    });
  });

  const json = (body: unknown, status = 200): Response =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

  function makeEvent(upload: () => Response = () => json({ success: true, clip: { id: CLIP_ID, status: 'ready' } })) {
    const fetch = vi.fn(async (url: string, init?: RequestInit) => {
      void init;
      if (url.endsWith('/subtitle')) return json({ success: true, subtitle: { format: 'srt', text: '1\n00:00:01,000 --> 00:00:02,000\nx\n' } });
      if (url.endsWith('/still')) return json({ success: true });
      if (url.endsWith('/upload')) return upload();
      return new Response('', { status: 404 });
    });
    const send = vi.fn();
    const cookies = { get: vi.fn(async () => [{ value: 'xsrf123' }]) };
    return { event: { sender: { session: { fetch, cookies }, send, isDestroyed: () => false } }, fetch, send };
  }

  const request = { clipId: CLIP_ID, uploadToken: TOKEN, start: 100, end: 110, sources: [SRC('1080p'), SRC('720p')], fileName: 'Frieren - 1. Bölüm' };

  it('renders, uploads still + mp4 with token/CSRF headers, copies to Downloads and cleans up', async () => {
    const { event, fetch, send } = makeEvent();
    const result = (await ipc.__invoke(CLIP_CHANNELS.RENDER, event, request)) as { ok: boolean; path: string; clip: unknown };
    expect(result.ok).toBe(true);
    expect(result.path).toBe(path.join(downloads, 'AnimeciX Klipler', 'Frieren - 1. Bölüm.mp4'));
    expect(readFileSync(result.path, 'utf8')).toBe('mp4bytes');
    expect(result.clip).toEqual({ id: CLIP_ID, status: 'ready' });

    const upload = fetch.mock.calls.find(([url]) => String(url).endsWith('/upload'));
    const init = upload?.[1] as RequestInit & { headers: Record<string, string> };
    expect(init.method).toBe('POST');
    expect(init.headers['Content-Type']).toBe('video/mp4');
    expect(init.headers['X-Clip-Upload-Token']).toBe(TOKEN);
    expect(init.headers['X-XSRF-TOKEN']).toBe('xsrf123');
    expect(init.headers['X-Animecix-Client']).toBe('desktop');
    expect(fetch.mock.calls.map(([url]) => String(url).split('/').pop())).toEqual(['subtitle', 'still', 'upload']);

    const runs = readFileSync(argsLog, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { args: string[] });
    const render = runs[0].args;
    expect(render[render.indexOf('-i') + 1]).toBe(SRC('720p').url);
    expect(render[render.indexOf('-c:v') + 1]).toBe('libx264');
    expect(render).toContain(`Referer: https://${CDN}/\r\n`);
    expect(render.join(' ')).toContain("subtitles='sub.srt'");
    expect(readdirSync(temp)).toEqual([]); // temp dir removed
    const phases = send.mock.calls.map(([, p]) => (p as { phase: string }).phase);
    expect(phases).toContain('render');
    expect(phases[phases.length - 1]).toBe('done');
  });

  it('refuses sources outside the allowlist without spawning ffmpeg', async () => {
    const { event, fetch } = makeEvent();
    const result = await ipc.__invoke(CLIP_CHANNELS.RENDER, event, { ...request, sources: [EVIL('720p')] });
    expect(result).toEqual({ ok: false, error: 'source' });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('reports render failures and cleans the temp dir', async () => {
    process.env.FAKE_FFMPEG_FAIL = 'Connection reset by peer';
    const { event, fetch } = makeEvent();
    expect(await ipc.__invoke(CLIP_CHANNELS.RENDER, event, request)).toEqual({ ok: false, error: 'render' });
    expect(fetch.mock.calls.some(([url]) => String(url).endsWith('/upload'))).toBe(false);
    expect(readdirSync(temp)).toEqual([]);
  });

  it("passes the API's Turkish message on a refused upload and keeps nothing in Downloads", async () => {
    const { event } = makeEvent(() => json({ success: false, message: 'Klip süresi istenen aralıkla uyuşmuyor.' }, 422));
    expect(await ipc.__invoke(CLIP_CHANNELS.RENDER, event, request)).toEqual({
      ok: false,
      error: 'upload',
      status: 422,
      message: 'Klip süresi istenen aralıkla uyuşmuyor.',
    });
    expect(readdirSync(downloads)).toEqual([]);
  });

  it('answers unavailable without render deps and invalid for bad input', async () => {
    const { event } = makeEvent();
    expect(await ipc.__invoke(CLIP_CHANNELS.RENDER, event, { ...request, uploadToken: 'x' })).toEqual({ ok: false, error: 'invalid' });
    registerClipsIpc({ siteUrl: 'https://animecix.tv', downloadsDir: () => downloads });
    expect(await ipc.__invoke(CLIP_CHANNELS.RENDER, event, request)).toEqual({ ok: false, error: 'unavailable' });
  });
});
