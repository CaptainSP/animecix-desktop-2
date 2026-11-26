import { spawn } from 'node:child_process';
import { promises as fsp } from 'node:fs';
import path from 'node:path';
import {
  buildRenderArgs,
  buildStillArgs,
  encoderChain,
  isHardwareEncoderFailure,
  parseProgressSeconds,
  progressPercent,
  type SubtitleFormat,
  type VideoEncoder,
} from './clip-render';

/**
 * Runs the bundled ffmpeg for one desktop clip render (UX-ROADMAP step 14).
 * No Electron imports: the IPC layer (clips.ipc.ts) owns validation, the
 * source allowlist, the API calls and the Downloads copy; this module only
 * spawns ffmpeg (argument array, never a shell) inside a temp dir it creates.
 */

/** Whole render budget, hardware attempt + libx264 retry. */
export const RENDER_BUDGET_MS = 3 * 60 * 1000;
/** The libx264 retry is skipped when less than this is left. */
const MIN_RETRY_MS = 20 * 1000;
const STILL_TIMEOUT_MS = 20 * 1000;
const STDERR_TAIL_CHARS = 4000;

const OUTPUT_FILE = 'clip.mp4';
const STILL_FILE = 'still.webp';

export class FfmpegError extends Error {
  constructor(
    message: string,
    readonly reason: 'exit' | 'timeout' | 'cancelled' | 'spawn'
  ) {
    super(message);
  }
}

export interface RunOptions {
  cwd: string;
  timeoutMs: number;
  signal?: AbortSignal;
  onStdout?: (text: string) => void;
  env?: NodeJS.ProcessEnv;
}

/**
 * Windows: the static ffmpeg's fontconfig ships without a config file, so
 * libass would find no fonts and burn in nothing. Point it at the system font
 * folder (WINDOWSFONTDIR is a fontconfig built-in) with a cache that survives
 * between renders. macOS/Linux builds find system fonts on their own.
 */
export function windowsFontsConf(cacheDir: string): string {
  const esc = (v: string) => v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return [
    '<?xml version="1.0"?>',
    '<!DOCTYPE fontconfig SYSTEM "fonts.dtd">',
    '<fontconfig>',
    '  <dir>WINDOWSFONTDIR</dir>',
    '  <dir>WINDOWSUSERFONTDIR</dir>',
    `  <cachedir>${esc(cacheDir)}</cachedir>`,
    '</fontconfig>',
    '',
  ].join('\n');
}

export function runFfmpeg(bin: string, args: string[], opts: RunOptions): Promise<void> {
  return new Promise((resolve, reject) => {
    if (opts.signal?.aborted) {
      reject(new FfmpegError('cancelled', 'cancelled'));
      return;
    }
    const child = spawn(bin, args, {
      cwd: opts.cwd,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      ...(opts.env ? { env: opts.env } : {}),
    });
    let stderr = '';
    let settled = false;
    let killedFor: 'timeout' | 'cancelled' | null = null;
    const kill = (why: 'timeout' | 'cancelled') => {
      killedFor = why;
      child.kill('SIGKILL');
    };
    const timer = setTimeout(() => kill('timeout'), opts.timeoutMs);
    const onAbort = () => kill('cancelled');
    opts.signal?.addEventListener('abort', onAbort, { once: true });
    const done = (error?: FfmpegError) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      opts.signal?.removeEventListener('abort', onAbort);
      if (error) reject(error);
      else resolve();
    };
    child.stdout.on('data', (chunk: Buffer) => opts.onStdout?.(chunk.toString()));
    child.stderr.on('data', (chunk: Buffer) => {
      stderr = (stderr + chunk.toString()).slice(-STDERR_TAIL_CHARS);
    });
    child.on('error', (error) => done(new FfmpegError(error.message, 'spawn')));
    child.on('close', (code, signal) => {
      if (code === 0) return done();
      if (killedFor) return done(new FfmpegError(killedFor, killedFor));
      done(new FfmpegError(`ffmpeg exited ${code ?? signal}: ${stderr.trim().slice(-500)}`, 'exit'));
    });
  });
}

export interface RenderInput {
  ffmpeg: string;
  /** Parent of the per-render temp dir (app temp). */
  tempRoot: string;
  url: string;
  start: number;
  duration: number;
  headerArgs: string[];
  subtitle?: { format: SubtitleFormat; text: string } | null;
  watermarkPath?: string;
  platform: NodeJS.Platform;
  signal?: AbortSignal;
  onProgress?: (percent: number) => void;
  /** Encoders known broken in this process (hardware failed once). */
  brokenEncoders?: Set<VideoEncoder>;
}

export interface RenderOutput {
  dir: string;
  clipPath: string;
  stillPath: string | null;
  encoder: VideoEncoder;
  renderMs: number;
}

async function readable(file: string | undefined): Promise<string | undefined> {
  if (!file) return undefined;
  try {
    await fsp.access(file);
    return file;
  } catch {
    return undefined;
  }
}

/**
 * Renders into a fresh temp dir (mkdtemp, our own names only). The caller
 * removes `dir` when done; on failure this function removes it itself.
 */
export async function renderClipFile(input: RenderInput): Promise<RenderOutput> {
  const started = Date.now();
  const dir = await fsp.mkdtemp(path.join(input.tempRoot, 'animecix-clip-'));
  try {
    let subtitleFile: string | undefined;
    if (input.subtitle) {
      subtitleFile = `sub.${input.subtitle.format}`;
      await fsp.writeFile(path.join(dir, subtitleFile), input.subtitle.text, 'utf8');
    }
    let env: NodeJS.ProcessEnv | undefined;
    if (subtitleFile && input.platform === 'win32') {
      const confPath = path.join(dir, 'fonts.conf');
      await fsp.writeFile(confPath, windowsFontsConf(path.join(input.tempRoot, 'animecix-fontcache')), 'utf8');
      env = { ...process.env, FONTCONFIG_FILE: confPath };
    }
    const watermark = await readable(input.watermarkPath);
    if (!watermark) console.warn('[clip] watermark missing; rendering without it');

    const chain = encoderChain(input.platform).filter((e) => e === 'libx264' || !input.brokenEncoders?.has(e));
    let lastError: unknown = null;
    let used: VideoEncoder | null = null;
    for (const encoder of chain) {
      const left = RENDER_BUDGET_MS - (Date.now() - started);
      if (used === null && lastError && left < MIN_RETRY_MS) break;
      try {
        await runFfmpeg(
          input.ffmpeg,
          buildRenderArgs({
            url: input.url,
            start: input.start,
            duration: input.duration,
            output: OUTPUT_FILE,
            encoder,
            headerArgs: input.headerArgs,
            subtitleFile,
            watermarkPath: watermark,
          }),
          {
            cwd: dir,
            timeoutMs: left,
            signal: input.signal,
            env,
            onStdout: (text) => {
              const seconds = parseProgressSeconds(text);
              if (seconds !== null) input.onProgress?.(progressPercent(seconds, input.duration));
            },
          }
        );
        used = encoder;
        break;
      } catch (error) {
        lastError = error;
        // Only a hardware encoder failure moves on to libx264; a dead source,
        // timeout or cancel would fail libx264 the same way.
        const hw = encoder !== 'libx264';
        if (!hw || !(error instanceof FfmpegError) || error.reason !== 'exit' || !isHardwareEncoderFailure(error.message)) {
          throw error;
        }
        console.warn(`[clip] ${encoder} failed, falling back:`, error.message);
        input.brokenEncoders?.add(encoder);
      }
    }
    if (!used) throw lastError ?? new FfmpegError('no encoder', 'exit');

    let stillPath: string | null = path.join(dir, STILL_FILE);
    try {
      await runFfmpeg(input.ffmpeg, buildStillArgs(OUTPUT_FILE, input.duration, STILL_FILE), {
        cwd: dir,
        timeoutMs: STILL_TIMEOUT_MS,
        signal: input.signal,
      });
    } catch (error) {
      if (error instanceof FfmpegError && error.reason === 'cancelled') throw error;
      console.warn('[clip] still failed:', error instanceof Error ? error.message : error); // non-fatal
      stillPath = null;
    }
    return { dir, clipPath: path.join(dir, OUTPUT_FILE), stillPath, encoder: used, renderMs: Date.now() - started };
  } catch (error) {
    await fsp.rm(dir, { recursive: true, force: true }).catch((): undefined => undefined); // non-fatal
    throw error;
  }
}
