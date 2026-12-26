import { useEffect, useState } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { MOBILE_USER_AGENT } from '../../constants/browser';
import {
  parseEpisodeTriple,
  sanitizePosterUrl,
  type WatchRecord,
} from '../../hooks/browser/watchHistoryLogic';

// v2：废弃旧版可能误采到站点占位图/图标的缓存，升级为属性优先 + 详情页回溯 + 防盗链头
const POSTER_CACHE_KEY = '@cinema_web_posters_v2';
const MAX_CACHE_ENTRIES = 160;
const FETCH_TIMEOUT_MS = 6500;

let memoryCache: Record<string, string> = {};
let cacheLoaded = false;
let cacheLoadPromise: Promise<void> | null = null;
const inFlightByPage = new Map<string, Promise<string | null>>();

/**
 * 过滤站点 UI 图标、加载占位图、空盒子提示图、二维码、广告图等非影片封面。
 */
const NON_POSTER_URL_RE =
  /(\.(svg|ico|gif)(\?|#|$))|((?:^|[\/._-])(logo|icon|icons|avatar|qrcode|erweima|empty|nopic|no[_-]?pic|none|blank|default|loading|load|box|appdown|download|kefu|service|tips|error|404|favicon|placeholder|btn|button|bg[_-]?|ad|ads|adv|advert)(?:$|[\/._-]))|(\/static\/(?:img|images|icon)\/)|(\/template\/[^/]+\/(?:img|images)\/)/i;

function isLikelyPosterUrl(url: string): boolean {
  if (!url || !/^https?:\/\//i.test(url)) return false;
  if (NON_POSTER_URL_RE.test(url)) return false;
  return true;
}

/**
 * 注入到内置浏览器 WebView 的真实剧照/海报提取脚本：
 * - 优先 og:image / twitter:image / JSON-LD image / <video poster>；
 * - 其次检索带 data-original / data-src / background-image 的海报元素与大尺寸真实 <img>；
 * - 严格过滤 .gif/.svg/图标/空盒占位图，并优先匹配 alt 包含当前页标题的图片。
 */
export const PAGE_POSTER_EXTRACT_SCRIPT = `
(function(){
  try {
    var BAD = /(\\.(svg|ico|gif)(\\?|#|$))|((?:^|[\\/._-])(logo|icon|icons|avatar|qrcode|erweima|empty|nopic|no[_-]?pic|none|blank|default|loading|load|box|appdown|download|kefu|service|tips|error|404|favicon|placeholder|btn|button|ad|ads|adv|advert)(?:$|[\\/._-]))|(\\/static\\/(?:img|images|icon)\\/)|(\\/template\\/[^/]+\\/(?:img|images)\\/)/i;
    function abs(u) {
      if (!u || typeof u !== 'string') return '';
      var s = u.trim().replace(/^['"]|['"]$/g, '');
      if (!s || /^data:|^blob:|^javascript:/i.test(s)) return '';
      try {
        var resolved = new URL(s, location.href).href;
        if (!/^https?:\\/\\//i.test(resolved)) return '';
        if (BAD.test(resolved)) return '';
        return resolved;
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
      var titleTokens = (document.title || '').split(/[\\s\\-_—|《》【】\\[\\]()（）]+/).filter(function(t){ return t && t.length >= 2; }).slice(0, 3);
      var bestScore = 0;
      var nodes = document.querySelectorAll('img, a[data-original], div[data-original], [style*="background-image"]');
      for (var k = 0; k < nodes.length; k++) {
        var node = nodes[k];
        var cand = '';
        var bg = node.style && node.style.backgroundImage ? node.style.backgroundImage : '';
        var bgMatch = bg ? /url\\(([^)]+)\\)/i.exec(bg) : null;
        cand = abs(
          node.getAttribute('data-original') ||
          node.getAttribute('data-src') ||
          node.getAttribute('data-echo') ||
          node.getAttribute('data-lazy') ||
          (bgMatch ? bgMatch[1] : '') ||
          (node.tagName === 'IMG' ? (node.currentSrc || node.getAttribute('src') || '') : '')
        );
        if (!cand) continue;
        var rect = node.getBoundingClientRect ? node.getBoundingClientRect() : null;
        var w = (node.naturalWidth || (rect ? rect.width : 0) || 0);
        var h = (node.naturalHeight || (rect ? rect.height : 0) || 0);
        if (w < 120 || h < 120) continue;
        var ratio = w / Math.max(1, h);
        if (ratio > 3.2 || ratio < 0.35) continue;
        var score = Math.min(w * h, 400000);
        var alt = ((node.getAttribute('alt') || '') + ' ' + (node.getAttribute('title') || '')).toLowerCase();
        var cls = (node.className && typeof node.className === 'string' ? node.className : '').toLowerCase();
        for (var t = 0; t < titleTokens.length; t++) {
          if (alt.indexOf(titleTokens[t].toLowerCase()) >= 0) { score *= 4; break; }
        }
        if (/poster|cover|vod|pic|thumb|detail|movie|film/.test(cls)) score *= 1.8;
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
            const clean: Record<string, string> = {};
            for (const [k, v] of Object.entries(parsed)) {
              if (typeof v === 'string' && isLikelyPosterUrl(v)) {
                clean[k] = v;
              }
            }
            memoryCache = { ...clean, ...memoryCache };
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

export function rememberWebPoster(
  pageUrl: string | null | undefined,
  posterUrl: string | null | undefined,
): string {
  const safePoster = sanitizePosterUrl(posterUrl);
  if (!safePoster || !isLikelyPosterUrl(safePoster) || !pageUrl) return '';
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
  if (pageKey && memoryCache[pageKey] && isLikelyPosterUrl(memoryCache[pageKey]!)) {
    return memoryCache[pageKey]!;
  }
  const showKey = buildShowLookupKey(pageUrl);
  if (showKey && memoryCache[showKey] && isLikelyPosterUrl(memoryCache[showKey]!)) {
    return memoryCache[showKey]!;
  }
  return '';
}

function resolveCandidateUrl(raw: string | undefined, baseUrl: string): string {
  if (!raw) return '';
  const cleaned = raw
    .trim()
    .replace(/&amp;/g, '&')
    .replace(/\\\//g, '/')
    .replace(/^['"]|['"]$/g, '');
  if (!cleaned || /^data:|^blob:|^javascript:/i.test(cleaned)) return '';
  try {
    const resolved = new URL(cleaned, baseUrl).href;
    const safe = sanitizePosterUrl(resolved);
    return isLikelyPosterUrl(safe) ? safe : '';
  } catch {
    return '';
  }
}

function readAttr(tag: string, attrName: string): string {
  const re = new RegExp(`\\b${attrName}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i');
  const m = re.exec(tag);
  return (m?.[1] ?? m?.[2] ?? '').trim();
}

function extractTitleTokens(title: string | undefined): string[] {
  if (!title) return [];
  return title
    .split(/[\s\-_—|《》【】\[\]()（）,，:：·]+/)
    .map((s) => s.trim().toLowerCase())
    .filter((s) => s.length >= 2)
    .slice(0, 3);
}

function extractPosterFromHtml(html: string, baseUrl: string, recordTitle?: string): string {
  if (!html) return '';

  // 1. OpenGraph / Twitter Card / image_src meta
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

  // 2. JSON-LD "image" 或播放器脚本内 vod_pic / poster 字段
  const scriptPicPatterns = [
    /["']vod_pic["']\s*:\s*["']([^"']+)["']/i,
    /["'](?:poster|cover|pic_url)["']\s*:\s*["'](https?:\\?\/\\?\/[^"']+\.(?:jpg|jpeg|webp|png)[^"']*)["']/i,
    /<video[^>]+poster=["']([^"']+)["']/i,
  ];
  for (const re of scriptPicPatterns) {
    const match = re.exec(html);
    const resolved = resolveCandidateUrl(match?.[1], baseUrl);
    if (resolved) return resolved;
  }

  // 3. 逐标签解析 <img> / <a data-original> / <div data-original> / background-image，
  //    严格按 data-original > data-src > data-echo > data-lazy > background-image > src 取值，
  //    绝不让 src="/loading-box.png" 盖过 data-original="https://real-poster.jpg"。
  const titleTokens = extractTitleTokens(recordTitle);
  let bestUrl = '';
  let bestScore = 0;

  const tagRegex = /<(?:img|a|div)\b[^>]*>/gi;
  let tagMatch: RegExpExecArray | null;
  while ((tagMatch = tagRegex.exec(html)) !== null) {
    const tag = tagMatch[0];
    const isImg = /^<img\b/i.test(tag);

    const styleAttr = readAttr(tag, 'style');
    const bgMatch = styleAttr ? /background-image\s*:\s*url\(([^)]+)\)/i.exec(styleAttr) : null;

    const rawCandidate =
      readAttr(tag, 'data-original') ||
      readAttr(tag, 'data-src') ||
      readAttr(tag, 'data-echo') ||
      readAttr(tag, 'data-lazy') ||
      (bgMatch?.[1] ?? '') ||
      (isImg ? readAttr(tag, 'src') : '');

    const candidate = resolveCandidateUrl(rawCandidate, baseUrl);
    if (!candidate) continue;

    const altText = `${readAttr(tag, 'alt')} ${readAttr(tag, 'title')}`.toLowerCase();
    const className = readAttr(tag, 'class').toLowerCase();

    let score = 10;
    if (readAttr(tag, 'data-original') || readAttr(tag, 'data-src')) score += 15;
    if (/poster|cover|detail|vod|pic|thumb|movie|film|lazyload/.test(className)) score += 20;
    if (/\.(jpg|jpeg|webp)(\?|$)/i.test(candidate)) score += 12;
    if (titleTokens.some((tok) => altText.includes(tok))) score += 60;
    // 站外独立图床 / CDN 往往是真实影视海报，站内相对 /static/ 多为 UI 图标
    try {
      const baseHost = new URL(baseUrl).hostname;
      const candHost = new URL(candidate).hostname;
      if (candHost !== baseHost) score += 15;
    } catch {}

    if (score > bestScore) {
      bestScore = score;
      bestUrl = candidate;
    }
  }

  // 阈值保护：避免只有低置信度普通 <img> 时误选站点小图标
  return bestScore >= 25 ? bestUrl : '';
}

function buildCandidatePages(targetPage: string): string[] {
  const pages = [targetPage];
  const triple = parseEpisodeTriple(targetPage);
  if (triple?.vodId) {
    try {
      const u = new URL(targetPage);
      const origin = u.origin;
      const pathLower = u.pathname.toLowerCase();
      if (pathLower.includes('/play/')) {
        pages.push(`${origin}/detail/${triple.vodId}.html`);
        pages.push(`${origin}/voddetail/${triple.vodId}.html`);
      }
    } catch {}
  }
  return Array.from(new Set(pages));
}

async function fetchHtmlPoster(pageUrl: string, title?: string): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    let referer = pageUrl;
    try {
      referer = `${new URL(pageUrl).origin}/`;
    } catch {}
    const res = await fetch(pageUrl, {
      method: 'GET',
      credentials: 'omit',
      signal: controller.signal,
      headers: {
        'User-Agent': MOBILE_USER_AGENT,
        Referer: referer,
        Accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
      },
    });
    if (!res.ok) return '';
    const html = await res.text();
    return extractPosterFromHtml(html.slice(0, 260_000), res.url || pageUrl, title);
  } catch {
    return '';
  } finally {
    clearTimeout(timer);
  }
}

export function buildPosterImageHeaders(pageUrl: string | null | undefined): Record<string, string> {
  const headers: Record<string, string> = {
    'User-Agent': MOBILE_USER_AGENT,
  };
  if (pageUrl) {
    try {
      headers.Referer = `${new URL(pageUrl).origin}/`;
    } catch {}
  }
  return headers;
}

export async function resolveWebPosterForRecord(record: WatchRecord): Promise<string | null> {
  if (record.posterUrl) {
    const safe = sanitizePosterUrl(record.posterUrl);
    if (safe && isLikelyPosterUrl(safe)) return safe;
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
    try {
      const candidatePages = buildCandidatePages(targetPage);
      for (const candidateUrl of candidatePages) {
        const extracted = await fetchHtmlPoster(candidateUrl, record.title);
        if (extracted) {
          rememberWebPoster(targetPage, extracted);
          return extracted;
        }
      }
      return null;
    } finally {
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
        if (direct && isLikelyPosterUrl(direct)) {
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
