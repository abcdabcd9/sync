import type { PendingResumeInput } from '../../context/BrowserSessionContext';
import {
  decideResume,
  RESUME_ACTION,
  resolveHistoryNavigationTarget,
  resolveResumeSeconds,
  shouldResume,
  type WatchRecord,
} from '../../hooks/browser/watchHistoryLogic';

type ResumeHandoff =
  | { ok: true; task: PendingResumeInput & { pageUrl: string } }
  | { ok: false; message: string };

export function prepareCinemaHomeResume(record: WatchRecord): ResumeHandoff {
  const decision = decideResume(record, []);
  if (decision.action === RESUME_ACTION.UNAVAILABLE) {
    return { ok: false, message: '该记录缺少可用的播放地址，请重新搜索该视频。' };
  }
  const decisionUrl = decision.action === RESUME_ACTION.NAVIGATE_TO_PAGE ? decision.url : '';
  const pageUrl = resolveHistoryNavigationTarget({ record, decisionUrl });
  if (!pageUrl) {
    return { ok: false, message: '该记录缺少可用的剧集播放页，请重新搜索该视频。' };
  }
  return {
    ok: true,
    task: {
      recordKey: record.recordKey || record.mediaKey,
      mediaKey: record.mediaKey,
      pageUrl,
      mediaUrl: record.mediaUrl,
      seekSeconds: resolveResumeSeconds(record),
      title: record.title,
      episodeLabel: record.episodeLabel,
    },
  };
}

export function selectCinemaHomeHistory(watchList: readonly WatchRecord[]) {
  const featured = watchList.find((record) => shouldResume(record) && prepareCinemaHomeResume(record).ok);
  return {
    featured,
    recent: watchList.filter((record) => record.id !== featured?.id).slice(0, 3),
  };
}
