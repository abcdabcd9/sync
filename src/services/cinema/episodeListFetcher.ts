import { MOBILE_USER_AGENT } from '../../constants/browser';
import { parseEpisodeTriple } from '../../hooks/browser/watchHistoryLogic';
import type { EpisodeItem } from '../../types/cinema';

const FETCH_TIMEOUT_MS = 5000;

function cleanEpisodeLabel(raw: string): string {
  return raw
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * 轻量纯 HTTP 选集列表提取器：
 * 优先直接拉取播放页 HTML 解析同剧同线路 `<a href="/play/<vodId>-<srcId>-<epId>.html">` 选集，
 * 避免进入放映厅时立刻挂载 HiddenSnifferWebView 再开一套网页视频播放器抢占 HLS 带宽与硬解资源。
 * 若站点需要 JS 挑战（返回空），调用方再优雅降级到 HiddenSnifferWebView。
 */
export async function fetchEpisodeListFast(pageUrl: string): Promise<EpisodeItem[]> {
  if (!pageUrl || !/^https?:\/\//i.test(pageUrl)) return [];
  const triple = parseEpisodeTriple(pageUrl);
  if (!triple?.vodId || !triple.sourceId) return [];

  let origin = '';
  try {
    origin = new URL(pageUrl).origin;
  } catch {
    return [];
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(pageUrl, {
      method: 'GET',
      credentials: 'omit',
      signal: controller.signal,
      headers: {
        'User-Agent': MOBILE_USER_AGENT,
        Referer: `${origin}/`,
        Accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
      },
    });
    if (!res.ok) return [];
    const html = (await res.text()).slice(0, 1_200_000);

    const vodEsc = triple.vodId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const srcEsc = triple.sourceId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const anchorRe = new RegExp(
      `<a\\b[^>]*href=["']([^"']*\\/play\\/${vodEsc}-${srcEsc}-(\\d+)\\.html(?:\\?[^"']*)?)["'][^>]*>([\\s\\S]{0,160}?)<\\/a>`,
      'gi',
    );

    const seen = new Set<number>();
    const episodes: EpisodeItem[] = [];
    let match: RegExpExecArray | null;
    while ((match = anchorRe.exec(html)) !== null) {
      const rawHref = match[1] || '';
      const epId = Number(match[2]);
      if (!Number.isFinite(epId) || epId <= 0 || seen.has(epId)) continue;
      seen.add(epId);

      let absUrl = '';
      try {
        absUrl = new URL(rawHref, res.url || pageUrl).href;
      } catch {
        continue;
      }
      const label = cleanEpisodeLabel(match[3] || '') || `第${episodes.length + 1}集`;
      episodes.push({
        url: absUrl,
        label,
        vodId: triple.vodId,
        sourceId: triple.sourceId,
        episodeId: epId,
      });
    }

    return episodes;
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}
