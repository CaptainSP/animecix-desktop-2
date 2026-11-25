// Minimal client for animecix-js from the main process, riding the main
// window's session (login cookie) like src/clips does. Never talks to
// animecix-history directly — history is IP-allowlisted and only animecix-js
// may call it.
//
// POSTs need the XSRF double-submit header (animecix-js csrf-protection.ts):
// the value of the XSRF-TOKEN cookie echoed in X-XSRF-TOKEN. Any /secure GET
// seeds that cookie when missing.

import type { ResolveResult, ResolvedEpisode } from './autodownload.types';

export type FetchFn = (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string }) => Promise<{
  status: number;
  ok: boolean;
  json(): Promise<unknown>;
}>;

export interface SiteApiDeps {
  siteUrl: string;
  fetch: FetchFn;
  getCookie: (name: string) => Promise<string | null>;
}

export type PostResult = { kind: 'ok'; body: unknown } | { kind: 'auth' } | { kind: 'http'; status: number } | { kind: 'network' };

const XSRF_COOKIE = 'XSRF-TOKEN';

export class SiteApi {
  constructor(private deps: SiteApiDeps) {}

  private url(path: string): string {
    return new URL(path, this.deps.siteUrl).toString();
  }

  async get(path: string): Promise<PostResult> {
    try {
      const res = await this.deps.fetch(this.url(path), { headers: { Accept: 'application/json' } });
      if (res.status === 401) return { kind: 'auth' };
      if (!res.ok) return { kind: 'http', status: res.status };
      return { kind: 'ok', body: await res.json() };
    } catch {
      return { kind: 'network' };
    }
  }

  async post(path: string, body: unknown): Promise<PostResult> {
    let token = await this.deps.getCookie(XSRF_COOKIE);
    if (!token) {
      // Seeds the cookie (csrfProtection issues it on any /secure request).
      // A cheap, uncached, Mongo-only personal GET — nothing that fans out to
      // animecix-history.
      await this.get('/secure/notifications/subscriptions');
      token = await this.deps.getCookie(XSRF_COOKIE);
    }
    try {
      const res = await this.deps.fetch(this.url(path), {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          ...(token ? { 'X-XSRF-TOKEN': token } : {}),
        },
        body: JSON.stringify(body),
      });
      if (res.status === 401) return { kind: 'auth' };
      if (!res.ok) return { kind: 'http', status: res.status };
      let parsed: unknown = null;
      try { parsed = await res.json(); } catch { /* empty body is fine */ }
      return { kind: 'ok', body: parsed };
    } catch {
      return { kind: 'network' };
    }
  }

  /**
   * Resolves one episode through animecix-js's batch-download endpoints (the
   * same ones the site's "Toplu İndir" uses). `translator` is sent as a hint;
   * the current backend ignores it and returns its own top-ranked source, so
   * the caller decides whether that source is acceptable.
   */
  async resolveEpisode(titleId: string, season: number, episode: number, translator: string): Promise<ResolveResult> {
    // The GET also seeds XSRF-TOKEN for the POST (batch-download-controller).
    const tree = await this.get(`/secure/batch-download/${encodeURIComponent(titleId)}/episodes`);
    if (tree.kind === 'auth') return { kind: 'auth' };
    if (tree.kind === 'network') return { kind: 'error', message: 'network' };
    if (tree.kind === 'http') {
      return tree.status === 404 ? { kind: 'missing', reason: 'title_not_found' } : { kind: 'error', message: `http_${tree.status}` };
    }

    const res = await this.post(`/secure/batch-download/${encodeURIComponent(titleId)}/videos`, {
      episodes: [{ season, episode }],
      translator: translator || undefined,
    });
    if (res.kind === 'auth') return { kind: 'auth' };
    if (res.kind === 'network') return { kind: 'error', message: 'network' };
    if (res.kind === 'http') return { kind: 'error', message: `http_${res.status}` };
    return parseVideosResponse(res.body);
  }
}

/** Validates the batch-download response shape; exported for tests. */
export function parseVideosResponse(body: unknown): ResolveResult {
  const data = body as {
    title?: { name?: unknown; poster?: unknown };
    data?: unknown;
    missing?: { reason?: unknown }[];
  } | null;
  const list = Array.isArray(data?.data) ? (data?.data as Record<string, unknown>[]) : [];
  const first = list[0];
  if (!first) {
    const reason = typeof data?.missing?.[0]?.reason === 'string' ? (data.missing[0].reason as string) : 'no_video';
    return { kind: 'missing', reason };
  }
  const urls = Array.isArray(first.urls)
    ? (first.urls as Record<string, unknown>[])
        .filter((u) => typeof u.url === 'string')
        .map((u) => ({ label: String(u.label ?? ''), url: u.url as string, size: typeof u.size === 'number' ? u.size : undefined }))
    : [];
  if (urls.length === 0) return { kind: 'missing', reason: 'no_source' };
  const subs = Array.isArray(first.subs)
    ? (first.subs as Record<string, unknown>[])
        .filter((s) => typeof s.url === 'string' && (s.url as string).startsWith('https://'))
        .map((s) => ({ language: String(s.language ?? s.name ?? 'tr'), url: s.url as string }))
    : [];
  const video: ResolvedEpisode = {
    episodeId: String(first.episodeId ?? ''),
    season: Number(first.season),
    episode: Number(first.episode),
    downloadTitle: String(first.downloadTitle ?? ''),
    translator: String(first.translator ?? ''),
    urls,
    subs,
    titleName: typeof data?.title?.name === 'string' ? data.title.name : '',
    poster: typeof data?.title?.poster === 'string' ? data.title.poster : '',
  };
  return { kind: 'ok', video };
}
