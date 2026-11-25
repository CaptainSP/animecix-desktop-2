// Wires UX-ROADMAP step 13 into the main process: site API over the main
// window's session, the auto-downloader, the offline sync queue and IPC.

import { net, Notification, type BrowserWindow } from 'electron';
import log from 'electron-log';
import type { DownloadQueue } from '../download/DownloadQueue';
import { deleteDownloadedEpisode, startEpisodeDownload } from '../download/download.ipc';
import type { StorageService } from '../storage/StorageService';
import { OfflineSyncService } from '../offline-sync/OfflineSyncService';
import { AutoDownloadService } from './AutoDownloadService';
import { registerAutoDownloadIpc } from './autodownload.ipc';
import { SiteApi, type FetchFn } from './site-api';

/** How often due auto-download jobs are re-checked. */
const AUTODOWNLOAD_TICK_MS = 5 * 60 * 1000;
/** How often the offline sync queue is flushed when online. */
const SYNC_TICK_MS = 2 * 60 * 1000;

export interface AutoDownloadRuntime {
  autoDownload: AutoDownloadService;
  sync: OfflineSyncService;
  dispose(): void;
}

export function setupAutoDownload(opts: {
  storage: StorageService;
  queue: DownloadQueue;
  getWindow: () => BrowserWindow | null;
  siteUrl: string;
}): AutoDownloadRuntime {
  const { storage, queue, getWindow, siteUrl } = opts;

  const session = () => {
    const win = getWindow();
    if (!win || win.isDestroyed()) throw new Error('main window unavailable');
    return win.webContents.session;
  };

  const api = new SiteApi({
    siteUrl,
    fetch: ((url, init) => session().fetch(url, init)) as FetchFn,
    getCookie: async (name) => {
      try {
        const cookies = await session().cookies.get({ url: siteUrl, name });
        return cookies[0]?.value ?? null;
      } catch {
        return null;
      }
    },
  });

  const notify = (title: string, body: string) => {
    if (Notification.isSupported()) new Notification({ title, body }).show();
  };

  const autoDownload = new AutoDownloadService({
    store: storage,
    resolve: (titleId, season, episode, translator) => api.resolveEpisode(titleId, season, episode, translator),
    enqueue: async (video, url) => {
      await startEpisodeDownload(queue, storage, video.episodeId, url, video.downloadTitle || video.episodeId, video.subs, {
        animeTitle: video.titleName,
        seasonNumber: String(video.season),
        episodeNumber: String(video.episode),
        translator: video.translator,
        posterUrl: video.poster,
      });
      log.info(`[autodownload] queued ${video.episodeId}`);
      notify('Yeni bölüm indiriliyor', video.downloadTitle);
    },
    deleteEpisode: async (episodeId) => {
      deleteDownloadedEpisode(queue, storage, episodeId);
      log.info(`[autodownload] removed watched ${episodeId}`);
    },
    notify,
  });

  const sync = new OfflineSyncService({
    store: storage,
    post: (path, body) => api.post(path, body),
    isOnline: () => net.isOnline(),
  });

  registerAutoDownloadIpc(storage, autoDownload, sync);
  autoDownload.start(AUTODOWNLOAD_TICK_MS);
  sync.start(SYNC_TICK_MS);

  return {
    autoDownload,
    sync,
    dispose() {
      autoDownload.stop();
      sync.stop();
    },
  };
}
