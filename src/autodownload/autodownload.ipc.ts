// IPC for UX-ROADMAP step 13 (auto-download, offline progress, sync account).
// Inputs come from animecix.tv (or the offline player page) and are validated
// here — the renderer never supplies a URL or a path.

import { ipcMain } from 'electron';
import type { AutoDownloadPref, AutoDownloadSettings, AutoDownloadStore } from './autodownload.types';
import { normaliseQualityPref } from './quality';
import type { AutoDownloadService } from './AutoDownloadService';
import type { OfflineSyncService } from '../offline-sync/OfflineSyncService';

export const AUTODOWNLOAD_CHANNELS = {
  GET_PREF: 'autodownload:getPref',
  SET_PREF: 'autodownload:setPref',
  GET_SETTINGS: 'autodownload:getSettings',
  SET_SETTINGS: 'autodownload:setSettings',
  LIST_JOBS: 'autodownload:listJobs',
  REPORT_PROGRESS: 'offline:reportProgress',
  SET_ACCOUNT: 'sync:setAccount',
} as const;

const TITLE_ID = /^\d{1,12}$/;
const MAX_TEXT = 200;
/** 1 GB floor: a smaller cap would block every episode. */
const MIN_MAX_BYTES = 1024 * 1024 * 1024;
const MAX_MAX_BYTES = 10 * 1024 * 1024 * 1024 * 1024;

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim().slice(0, MAX_TEXT) : '';
}

export function parsePrefInput(input: unknown, existing: AutoDownloadPref | null): AutoDownloadPref | null {
  if (!input || typeof input !== 'object') return null;
  const raw = input as Record<string, unknown>;
  const titleId = String(raw.titleId ?? '');
  if (!TITLE_ID.test(titleId)) return null;
  return {
    titleId,
    enabled: raw.enabled === undefined ? existing?.enabled ?? false : raw.enabled === true,
    translator: raw.translator === undefined ? existing?.translator ?? '' : text(raw.translator),
    quality: raw.quality === undefined ? existing?.quality ?? 'best' : normaliseQualityPref(raw.quality),
    titleName: raw.titleName === undefined ? existing?.titleName ?? '' : text(raw.titleName),
  };
}

export function parseSettingsInput(input: unknown): Partial<AutoDownloadSettings> {
  if (!input || typeof input !== 'object') return {};
  const raw = input as Record<string, unknown>;
  const out: Partial<AutoDownloadSettings> = {};
  if (typeof raw.maxBytes === 'number' && Number.isFinite(raw.maxBytes)) {
    out.maxBytes = Math.min(MAX_MAX_BYTES, Math.max(MIN_MAX_BYTES, Math.floor(raw.maxBytes)));
  }
  if (typeof raw.deleteWatched === 'boolean') out.deleteWatched = raw.deleteWatched;
  return out;
}

export function registerAutoDownloadIpc(
  store: AutoDownloadStore,
  autoDownload: AutoDownloadService,
  sync: OfflineSyncService,
): void {
  for (const channel of Object.values(AUTODOWNLOAD_CHANNELS)) ipcMain.removeHandler(channel);

  ipcMain.handle(AUTODOWNLOAD_CHANNELS.GET_PREF, (_event, titleId: unknown) => {
    const id = String(titleId ?? '');
    return TITLE_ID.test(id) ? store.getAutoDownloadPref(id) : null;
  });

  ipcMain.handle(AUTODOWNLOAD_CHANNELS.SET_PREF, (_event, input: unknown) => {
    const id = String((input as { titleId?: unknown } | null)?.titleId ?? '');
    const pref = parsePrefInput(input, TITLE_ID.test(id) ? store.getAutoDownloadPref(id) : null);
    if (!pref) return null;
    store.setAutoDownloadPref(pref);
    if (pref.enabled) void autoDownload.processDue();
    return pref;
  });

  ipcMain.handle(AUTODOWNLOAD_CHANNELS.GET_SETTINGS, () => store.getAutoDownloadSettings());

  ipcMain.handle(AUTODOWNLOAD_CHANNELS.SET_SETTINGS, (_event, input: unknown) => {
    store.setAutoDownloadSettings(parseSettingsInput(input));
    void autoDownload.processDue();
    return store.getAutoDownloadSettings();
  });

  ipcMain.handle(AUTODOWNLOAD_CHANNELS.LIST_JOBS, () => store.listAutoDownloadJobs());

  ipcMain.handle(AUTODOWNLOAD_CHANNELS.REPORT_PROGRESS, (_event, input: unknown) => {
    if (!input || typeof input !== 'object') return false;
    const raw = input as Record<string, unknown>;
    return sync.report({
      episodeId: String(raw.episodeId ?? ''),
      time: Number(raw.time),
      duration: Number(raw.duration),
    });
  });

  ipcMain.handle(AUTODOWNLOAD_CHANNELS.SET_ACCOUNT, (_event, input: unknown) => {
    if (input === null) {
      sync.setAccount(null);
      return true;
    }
    const raw = (input ?? {}) as Record<string, unknown>;
    const userId = String(raw.userId ?? '');
    if (!/^\d{1,15}$/.test(userId)) return false;
    sync.setAccount({ userId, recordHistory: raw.recordHistory !== false });
    return true;
  });
}
