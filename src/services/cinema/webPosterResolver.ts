import { useEffect, useState } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  parseEpisodeTriple,
  sanitizePosterUrl,
  type WatchRecord,
} from '../../hooks/browser/watchHistoryLogic';

const POSTER_CACHE_KEY = '@cinema_web_posters_v1';
const MAX_CACHE_ENTRIES = 160;
const FETCH_TIMEOUT_MS = 6000;

let memoryCache: Record<string, string> = {};
let cacheLoaded = false;
let cacheLoadPromise: Promise<void> | null = null;
const inFlightByPage = new Map<string, Promise<string | null>>();

/**
 * 注入到内置浏览器 WebView 的轻量封面提取脚本：
 * 优先级：og:image → twitter:image → <video poster> → 网页主海报 <img>（含 data-original / data-src 懒加载）。
 */
export const PAGE_POSTER_EXTRACT_SCRIPT = `
(function(){
  try {
    function abs(u) {
      if (!u || typeof u !== 'string') return '';
      var s = u.trim();
      if (!s || /^data:|^blob:|^javascript:/i.test(s)) return '';
      try {
        var resolved = new URL(s, location.href).href;
        return /^https?:\\/\\//i.test(resolved) ? resolved : '';
      } catch (e) { return ''; }
    }
    var found = '';
    var metas = [
      'meta[property="og:image"]',
      'meta[property="og:image:secure_url"]',
      'meta[name="og:image"]',
      'meta[name="twitter:image"]',
      'meta[property="twitter:image"]',
      'link[rel="image_src"]'
    ];
    for (var i = 0; i < metas.length && !found; i++) {
      var el = document.querySelector(metas[i]);
      if (el) found = abs(el.getAttribute('content') || el.getAttribute('href') || '');
    }
    if (!found) {
      var vids = document.querySelectorAll('video[poster]');
      for (var v = 0; v < vids.length && !found; v++) {
        found = abs(vids[v].getAttribute('poster') || '');
      }
    }
    if (!found) {
      var imgs = document.querySelectorAll('img');
      var bestScore = 0;
      for (var k = 0; k < imgs.length; k++) {
        var img = imgs[k];
        var cand = abs(
          img.getAttribute('data-original') ||
          img.getAttribute('data-src') ||
          img.getAttribute('data-lazy') ||
          img.currentSrc ||
          img.getAttribute('src') ||
          ''
        );
        if (!cand || /\\.svg(\\?|$)/i.test(cand) || /logo|icon|avatar|qrcode|banner|ad[_-]?/i.test(cand)) continue;
        var rect = img.getBoundingClientRect ? img.getBoundingClientRect() : null;
        var w = (img.naturalWidth || (rect ? rect.width : 0) || 0);
        var h = (img.naturalHeight || (rect ? rect.height : 0) || 0);
        if (w < 110 || h < 90) continue;
        var area = w * h;
        var ratio = w / Math.max(1, h);
        var bonus = (ratio >= 0.5 && ratio <= 2.2) ? 1.5 : 0.7;
        var score = area * bonus;
        if (score > bestScore) {
          bestScore = score;
          found = cand;
        }
      }
    }
    if (found && window.ReactNativeWebView && window.ReactNativeWebView.postMessage) {
      window.ReactNativeWebView.postMessage(JSON.stringify({
        type: 'PAGE_POSTER',
        url: found,
        pageUrl: location.href
      }));
    }
  } catch (e) {}
  true;
})();
`;

function normalizePageLookupKey(pageUrl: string): string {
  const trimmed = (pageUrl || '').trim();
  if (!trimmed) return '';
  try {
    const u = new URL(trimmed);
    return `${u.origin}${u.pathname}`;
  } catch {
    return trimmed;
  }
}

function buildShowLookupKey(pageUrl: string): string {
  if (!pageUrl) return '';
  const triple = parseEpisodeTriple(pageUrl);
  if (!triple?.vodId) return '';
  try {
    const u = new URL(pageUrl);
    return `show::${u.hostname.toLowerCase()}::${triple.vodId}`;
  } catch {
    return `show::${triple.vodId}`;
  }
}

async function ensureCacheLoaded(): Promise<void> {
  if (cacheLoaded) return;
  if (!cacheLoadPromise) {
    cacheLoadPromise = AsyncStorage.getItem(POSTER_CACHE_KEY)
      .then((raw) => {
        if (raw) {
          const parsed = JSON.parse(raw);
          if (parsed && typeof parsed === 'object') {
            memoryCache = { ...parsed, ...memoryCache };
          }
        }
      })
      .catch(() => {})
      .finally(() => {
        cacheLoaded = true;
      });
  }
  await cacheLoadPromise;
}

function persistCacheSoon(): void {
  const keys = Object.keys(memoryCache);
  if (keys.length > MAX_CACHE_ENTRIES) {
    const trimmed: Record<string, string> = {};
    for (const k of keys.slice(keys.length - MAX_CACHE_ENTRIES)) {
      trimmed[k] = memoryCache[k]!;
    }
    memoryCache = trimmed;
  }
  AsyncStorage.setItem(POSTER_CACHE_KEY, JSON.stringify(memoryCache)).catch(() => {});
}

export function rememberWebPoster(pageUrl: string | null | undefined, posterUrl: string | null | undefined): string {
  const safePoster = sanitizePosterUrl(posterUrl);
  if (!safePoster || !pageUrl) return '';
  const pageKey = normalizePageLookupKey(pageUrl);
  const showKey = buildShowLookupKey(pageUrl);
  let changed = false;
  if (pageKey && memoryCache[pageKey] !== safePoster) {
    memoryCache[pageKey] = safePoster;
    changed = true;
  }
  if (showKey && memoryCache[showKey] !== safePoster) {
    memoryCache[showKey] = safePoster;
    changed = true;
  }
  if (changed) persistCacheSoon();
  return safePoster;
}

export function getCachedWebPoster(pageUrl: string | null | undefined): string {
  if (!pageUrl) return '';
  const pageKey = normalizePageLookupKey(pageUrl);
  if (pageKey && memoryCache[pageKey]) return memoryCache[pageKey]!;
  const showKey = buildShowLookupKey(pageUrl);
  if (showKey && memoryCache[showKey]) return memoryCache[showKey]!;
  return '';
}

function resolveCandidateUrl(raw: string | undefined, baseUrl: string): string {
  if (!raw) return '';
  const cleaned = raw.trim().replace(/&amp;/g, '&');
  if (!cleaned || /^data:|^blob:|^javascript:/i.test(cleaned)) return '';
  try {
    const resolved = new URL(cleaned, baseUrl).href;
    return sanitizePosterUrl(resolved);
  } catch {
    return '';
  }
}

function extractPosterFromHtml(html: string, baseUrl: string): string {
  if (!html) return '';

  // 1. og:image / twitter:image meta tags (both attribute orders)
  const metaPatterns = [
    /<meta[^>]+(?:property|name)=["'](?:og:image(?::secure_url)?|twitter:image)["'][^>]+content=["']([^"']+)["']/i,
    /<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["'](?:og:image(?::secure_url)?|twitter:image)["']/i,
    /<link[^>]+rel=["']image_src["'][^>]+href=["']([^"']+)["']/i,
  ];
  for (const re of metaPatterns) {
    const match = re.exec(html);
    const resolved = resolveCandidateUrl(match?.[1], baseUrl);
    if (resolved) return resolved;
  }

  // 2. <video poster="...">
  const videoPoster = /<video[^>]+poster=["']([^"']+)["']/i.exec(html);
  const resolvedVideoPoster = resolveCandidateUrl(videoPoster?.[1], baseUrl);
  if (resolvedVideoPoster) return resolvedVideoPoster;

  // 3. Common video/vod poster containers (data-original / data-src / src)
  const imgMatches = html.matchAll(
    /<img[^>]+(?:data-original|data-src|data-lazy|src)=["']([^"']+)["'][^>]*>/gi,
  );
  for (const m of imgMatches) {
    const tag = m[0];
    const url = resolveCandidateUrl(m[1], baseUrl);
    if (!url) continue;
    if (/\.svg(\?|$)/i.test(url)) continue;
    if (/logo|icon|avatar|qrcode|favicon|loading|blank|placeholder|ad[_-]/i.test(url)) continue;
    if (/poster|cover|thumb|pic|vod|movie|film|lazyload/i.test(tag) || /\.(jpg|jpeg|webp|png)(\?|$)/i.test(url)) {
      return url;
    }
  }
  return '';
}

export async function resolveWebPosterForRecord(record: WatchRecord): Promise<string | null> {
  if (record.posterUrl) {
    const safe = sanitizePosterUrl(record.posterUrl);
    if (safe) return safe;
  }
  await ensureCacheLoaded();
  const targetPage = record.episodePageUrl || record.pageUrl || '';
  if (!targetPage || !/^https?:\/\//i.test(targetPage)) return null;

  const cached = getCachedWebPoster(targetPage);
  if (cached) return cached;

  const lookupKey = normalizePageLookupKey(targetPage);
  const existingPromise = inFlightByPage.get(lookupKey);
  if (existingPromise) return existingPromise;

  const task = (async (): Promise<string | null> => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    try {
      const res = await fetch(targetPage, {
        method: 'GET',
        credentials: 'omit',
        signal: controller.signal,
        headers: {
          Accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.8',
        },
      });
      if (!res.ok) return null;
      const html = await res.text();
      const extracted = extractPosterFromHtml(html.slice(0, 220_000), res.url || targetPage);
      if (extracted) {
        rememberWebPoster(targetPage, extracted);
        return extracted;
      }
      return null;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
      inFlightByPage.delete(lookupKey);
    }
  })();

  inFlightByPage.set(lookupKey, task);
  return task;
}

/**
 * 为影院主页「继续观看」与「观看历史」批量解析真实网页封面图（缓存优先 + 按需轻量抓取）。
 */
export function useCinemaRecordPosters(
  records: readonly (WatchRecord | undefined)[],
): Record<string, string> {
  const [posters, setPosters] = useState<Record<string, string>>({});

  const signature = records
    .filter((r): r is WatchRecord => Boolean(r))
    .map((r) => `${r.id}:${r.posterUrl || ''}:${r.episodePageUrl || r.pageUrl || ''}`)
    .join('|');

  useEffect(() => {
    const valid = records.filter((r): r is WatchRecord => Boolean(r));
    if (valid.length === 0) return undefined;

    let cancelled = false;
    void (async () => {
      await ensureCacheLoaded();
      if (cancelled) return;

      const immediate: Record<string, string> = {};
      const missing: WatchRecord[] = [];
      for (const rec of valid) {
        const direct = sanitizePosterUrl(rec.posterUrl);
        if (direct) {
          immediate[rec.id] = direct;
          continue;
        }
        const hit = getCachedWebPoster(rec.episodePageUrl || rec.pageUrl);
        if (hit) {
          immediate[rec.id] = hit;
        } else {
          missing.push(rec);
        }
      }

      if (Object.keys(immediate).length > 0 && !cancelled) {
        setPosters((prev) => ({ ...prev, ...immediate }));
      }

      if (missing.length === 0) return;

      await Promise.all(
        missing.map(async (rec) => {
          const resolved = await resolveWebPosterForRecord(rec);
          if (resolved && !cancelled) {
            setPosters((prev) => (prev[rec.id] === resolved ? prev : { ...prev, [rec.id]: resolved }));
          }
        }),
      );
    })();

    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- signature captures all relevant record fields
  }, [signature]);

  return posters;
}
