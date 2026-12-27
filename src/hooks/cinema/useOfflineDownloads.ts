// --- START OF FILE src/hooks/cinema/useOfflineDownloads.ts ---
import { useCallback, useEffect, useSyncExternalStore } from 'react';
import {
  cancelOfflineDownload,
  deleteOfflineDownload,
  getOfflineDownloadsSnapshot,
  importLocalVideo,
  importLocalVideoFromUri,
  loadOfflineDownloads,
  startOfflineDownload,
  subscribeOfflineDownloads,
  type StartDownloadParams,
} from '../../services/cinema/offlineDownloadManager';

export function useOfflineDownloads(ownerId: string | null) {
  const downloads = useSyncExternalStore(
    subscribeOfflineDownloads,
    () => getOfflineDownloadsSnapshot(ownerId),
    () => getOfflineDownloadsSnapshot(ownerId),
  );

  useEffect(() => {
    if (!ownerId) return;
    void loadOfflineDownloads(ownerId);
  }, [ownerId]);

  const startDownload = useCallback(
    async (params: Omit<StartDownloadParams, 'ownerId'>) => {
      if (!ownerId) {
        throw new Error('请先登录后再下载视频');
      }
      return await startOfflineDownload({ ...params, ownerId });
    },
    [ownerId],
  );

  const importVideo = useCallback(
    async (source: 'library' | 'files') => {
      if (!ownerId) {
        throw new Error('请先登录后再导入本地视频');
      }
      return await importLocalVideo(ownerId, source);
    },
    [ownerId],
  );

  const importVideoFromUri = useCallback(
    async (params: { uri: string; fileName?: string; durationSec?: number }) => {
      if (!ownerId) {
        throw new Error('请先登录后再导入本地视频');
      }
      return await importLocalVideoFromUri(ownerId, params);
    },
    [ownerId],
  );

  const removeDownload = useCallback(
    async (id: string) => {
      if (!ownerId) return;
      await deleteOfflineDownload(ownerId, id);
    },
    [ownerId],
  );

  const cancelDownload = useCallback((id: string) => {
    cancelOfflineDownload(id);
  }, []);

  const activeCount = downloads.filter(
    (item) => item.status === 'downloading' || item.status === 'remuxing',
  ).length;
  const completedCount = downloads.filter((item) => item.status === 'completed').length;

  return {
    downloads,
    activeCount,
    completedCount,
    startDownload,
    importVideo,
    importVideoFromUri,
    removeDownload,
    cancelDownload,
  };
}
// --- END OF FILE src/hooks/cinema/useOfflineDownloads.ts ---
