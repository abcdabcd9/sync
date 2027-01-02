import { useCallback, useEffect, useState } from 'react';
import { DeviceEventEmitter } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { MOBILE_USER_AGENT } from '../../constants/browser';
import {
  parseEpisodeTriple,
  sanitizePosterUrl,
  type WatchRecord,
} from '../../hooks/browser/watchHistoryLogic';

// v4：统一缓存「真实剧照海报 + 真实影视剧名」，优先查询同剧详情页（detail-pic + detail-title），
//     动态解析 LazyImageLoader/resourceDomainChecker 独立图床域名，并自动拦截旧缓存中失效的同域 /vod1/ 403 链接。
const MEDIA_CACHE_KEY = '@cinema_web_media_v4';
const MAX_CACHE_ENTRIES = 180;
const FETCH_TIMEOUT_MS = 6500;
const MAX_CONCURRENT_FETCHES = 4;

export interface CachedWebMediaMeta {
  posterUrl?: string;
  title?: string;
}

let memoryCache: Record<string, CachedWebMediaMeta> = {};
let cacheLoaded = false;
let cacheLoadPromise: Promise<void> | null = null;
const inFlightByPage = new Map<string, Promise<CachedWebMediaMeta>>();
const resourceBaseCache = new Map<string, Promise<string>>();

/**
 * 过滤站点 UI 图标、加载占位图、空盒子提示图、二维码、广告图等非影片封面。
 */
const NON_POSTER_URL_RE =
  /(\.(svg|ico|gif)(\?|#|$))|((?:^|[\/._-])(logo|icon|icons|avatar|qrcode|erweima|empty|nopic|no[_-]?pic|none|blank|default|loading|load|box|appdown|download|kefu|service|tips|error|404|favicon|placeholder|btn|button|bg[_-]?|ad|ads|adv|advert)(?:$|[\/._-]))|(\/static\/(?:img|images|icon)\/)|(\/template\/[^/]+\/(?:img|images)\/)|(\/vod1\/app\/icons\/)/i;

/** 站点防爬干扰字符（如 𝕜𝕜𝕪𝕤𝟘𝟙.𝕔𝕠𝕞 使用的 Unicode 数学粗体/花体字母数字） */
const UNICODE_DECOY_RE = /[\u{1D400}-\u{1D7FF}]/u;

/** 纯域名（含或不含 www./协议） */
const BARE_DOMAIN_RE =
  /^(?:https?:\/\/)?(?:www\.)?[a-z0-9-]+(?:\.[a-z0-9-]+)+(?:\/.*)?$/i;

/** 纯集数标签（如「第1集」「第 12 集」「EP01」「E02」） */
const PURE_EPISODE_LABEL_RE =
  /^(?:第\s*\d+\s*[集话話期季回]|EP?\s*\d+|更新至.*|全\d+[集话話期])$/i;

/** 无效/泛化提示标题 */
const GENERIC_INVALID_TITLE_RE =
  /^(?:正在播放|未知视频|未命名影片|视频加载失败|加载中|加载失败|亲爱的用户|请安装\s*APP|切换线路|选集播放|好片推荐|相关推荐|猜你喜欢|立即播放|播放页|首页|404|not found|error|loading|about:blank)$/i;

/** 常见影视站点后缀与观看描述词（用于从 <title> 中剥离站点名，保留真实剧名） */
const SITE_SUFFIX_SEGMENT_RE =
  /^(?:可可影视|可可电影|策驰影院|星空影院|达达兔|人人影视|人人美剧|低端影视|奈飞工厂|茶杯狐|厂长资源|片库|泥视频|欧乐影院|独播库|哔哩哔哩|bilibili|爱奇艺|腾讯视频|优酷|芒果TV|搜狐视频|乐视视频|西瓜视频|韩剧TV|樱花动漫|风车动漫|AGE动漫|.*(?:影视|影院|电影网|电视剧网|动漫网|视频网|在线观看|在线播放|免费观看|免费在线|高清免费|高清在线|全集免费|高清完整版|手机免费|最新免费|官方|官网|kkys|kekys|vod).*)$/i;

/** 尾部冗余清晰度 / 集数标签（跟在空格或分隔符后且前面已有真实片名时剥离） */
const TRAILING_NOISE_RE =
  /(?:[\s\-_—–|]+(?:第\s*\d+\s*[集话話期]|EP?\s*\d+|HD(?:中字|国语|粤语|英语)?|BD(?:中字|国语)?|TC(?:抢先版|清晰版)?|TS(?:抢先版)?|1080P|720P|4K|蓝光|超清|高清|完整版|未删减版|全集|免费观看|在线观看|在线播放))+$/i;

function isValidUnicodeCodePoint(code: number): boolean {
  return Number.isInteger(code) && code > 0 && code <= 0x10ffff && (code < 0xd800 || code > 0xdfff);
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&#(\d+);/g, (_m, dec) => {
      const code = Number(dec);
      return isValidUnicodeCodePoint(code) ? String.fromCodePoint(code) : '';
    })
    .replace(/&#x([0-9a-f]+);/gi, (_m, hex) => {
      const code = parseInt(hex, 16);
      return isValidUnicodeCodePoint(code) ? String.fromCodePoint(code) : '';
    });
}

function isLikelyPosterUrl(url: string): boolean {
  if (!url || !/^https?:\/\//i.test(url)) return false;
  if (NON_POSTER_URL_RE.test(url)) return false;
  return true;
}

/**
 * 判断一条海报 URL 是否可直接使用：
 * 拦截非海报占位图，以及像 `https://www.kkys20.com/vod1/vod/cover/...` 这类
 * 未经 `resourceDomainChecker` 重写到独立图床、直连会返回 HTTP 403 的同源 `/vod1/` 路径。
 */
export function isUsablePosterUrl(
  posterUrl: string | null | undefined,
  pageUrl?: string | null,
): boolean {
  const safe = sanitizePosterUrl(posterUrl);
  if (!safe || !isLikelyPosterUrl(safe)) return false;
  try {
    const posterParsed = new URL(safe);
    if (/^\/vod\d*\//i.test(posterParsed.pathname)) {
      const posterHost = posterParsed.hostname.toLowerCase().replace(/^www\./, '');
      if (pageUrl) {
        const pageHost = new URL(pageUrl).hostname.toLowerCase().replace(/^www\./, '');
        if (posterHost === pageHost) return false;
      }
      if (/kkys|kekys/i.test(posterHost)) return false;
    }
  } catch {
    return false;
  }
  return true;
}

/**
 * 清洗从网页 `<title>` / `og:title` / `.detail-pic img[alt]` / `.detail-title` 提取的影视剧名：
 * - 剔除站点防爬花体域名（如 `𝕜𝕜𝕪𝕤𝟘𝟙.𝕔𝕠𝕞`）与纯域名；
 * - 剥离「-高清免费在线观看-可可影视」等站点后缀与尾部冗余集数；
 * - 无效标题返回空串。
 */
export function cleanWebMediaTitle(rawTitle: string | null | undefined): string {
  if (typeof rawTitle !== 'string') return '';
  let text = decodeHtmlEntities(rawTitle).replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!text) return '';
  if (UNICODE_DECOY_RE.test(text)) return '';
  if (BARE_DOMAIN_RE.test(text)) return '';

  // 按常见站点标题分隔符切段，剥离尾部站点名 / 观看描述词
  const segments = text.split(/\s*(?:[-—–|_·]|——)\s*/).map((s) => s.trim()).filter(Boolean);
  if (segments.length > 1) {
    const kept: string[] = [];
    for (let i = 0; i < segments.length; i++) {
      const seg = segments[i]!;
      if (i > 0 && (SITE_SUFFIX_SEGMENT_RE.test(seg) || BARE_DOMAIN_RE.test(seg))) {
        break;
      }
      if (i === 0 && BARE_DOMAIN_RE.test(seg)) continue;
      kept.push(seg);
    }
    if (kept.length > 0) {
      text = kept.join('-');
    }
  }

  // 剥离外层书名号（如《狂飙》→ 狂飙）与尾部重复集数/清晰度词
  text = text.replace(/^[《〈「【\[]+/, '').replace(/[》〉」】\]]+$/, '').trim();
  const strippedNoise = text.replace(TRAILING_NOISE_RE, '').trim();
  if (strippedNoise.length >= 1) {
    text = strippedNoise;
  }
  text = text.replace(/^[《〈「【\[]+/, '').replace(/[》〉」】\]]+$/, '').trim();

  if (!text || text.length > 60) return '';
  if (UNICODE_DECOY_RE.test(text)) return '';
  if (BARE_DOMAIN_RE.test(text)) return '';
  if (PURE_EPISODE_LABEL_RE.test(text)) return '';
  if (GENERIC_INVALID_TITLE_RE.test(text)) return '';
  if (SITE_SUFFIX_SEGMENT_RE.test(text)) return '';
  return text;
}

/**
 * 判断标题是否为域名 / 集数 / 空值等占位文案（需要用抓取到的真实剧名替换）。
 */
export function isPlaceholderMediaTitle(
  title: string | null | undefined,
  domain?: string | null,
  episodeLabel?: string | null,
): boolean {
  const trimmed = (title || '').trim();
  if (!trimmed) return true;
  if (UNICODE_DECOY_RE.test(trimmed)) return true;
  if (BARE_DOMAIN_RE.test(trimmed)) return true;
  if (PURE_EPISODE_LABEL_RE.test(trimmed)) return true;
  if (GENERIC_INVALID_TITLE_RE.test(trimmed)) return true;
  const normTitle = trimmed.toLowerCase().replace(/^www\./, '');
  const normDomain = (domain || '').trim().toLowerCase().replace(/^www\./, '');
  if (normDomain && normTitle === normDomain) return true;
  if (episodeLabel && trimmed === episodeLabel.trim()) return true;
  return false;
}

/**
 * 为观看记录选择最终展示的影视剧名：
 * 优先使用真实非占位剧名；若旧记录存的是域名（kkys20.com）或纯集数（第1集），自动替换为真实解析出的剧名。
 */
export function resolveDisplayTitle(
  record: Pick<WatchRecord, 'title' | 'domain' | 'episodeLabel'> | null | undefined,
  resolvedTitle?: string | null,
  fallback = '未命名影片',
): string {
  const cleanResolved = cleanWebMediaTitle(resolvedTitle);
  const rawRecordTitle = record?.title?.trim() || '';
  if (
    rawRecordTitle &&
    !isPlaceholderMediaTitle(rawRecordTitle, record?.domain, record?.episodeLabel)
  ) {
    return rawRecordTitle;
  }
  if (cleanResolved) return cleanResolved;
  if (rawRecordTitle) return rawRecordTitle;
  if (record?.episodeLabel?.trim()) return record.episodeLabel.trim();
  if (record?.domain?.trim()) return record.domain.trim();
  return fallback;
}

/**
 * 注入到内置浏览器 WebView 的真实剧照 + 剧名提取脚本：
 * - 延迟 400ms 等待站点 LazyImageLoader 把相对路径替换成真实图床完整 URL；
 * - 同时提取海报 URL 与真实影视剧名（`.detail-pic img[alt]` / `.detail-title` / `og:title` / `document.title`），
 *   跳过站点防爬花体文字和隐藏节点。
 */
export const PAGE_POSTER_EXTRACT_SCRIPT = `
(function(){
  setTimeout(function(){
    try {
      var BAD = /(\\.(svg|ico|gif)(\\?|#|$))|((?:^|[\\/._-])(logo|icon|icons|avatar|qrcode|erweima|empty|nopic|no[_-]?pic|none|blank|default|loading|load|box|appdown|download|kefu|service|tips|error|404|favicon|placeholder|btn|button|bg[_-]?|ad|ads|adv|advert)(?:$|[\\/._-]))|(\\/static\\/(?:img|images|icon)\\/)|(\\/template\\/[^/]+\\/(?:img|images)\\/)|(\\/vod1\\/app\\/icons\\/)/i;
      var BARE_DOMAIN = /^(?:https?:\\/\\/)?(?:www\\.)?[a-z0-9-]+(?:\\.[a-z0-9-]+)+(?:\\/.*)?$/i;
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
      function pickVisibleTitle(el) {
        if (!el) return '';
        try {
          var cs = window.getComputedStyle ? window.getComputedStyle(el) : null;
          if (cs && (cs.display === 'none' || cs.visibility === 'hidden')) return '';
        } catch (e) {}
        var t = (el.textContent || '').replace(/\\s+/g, ' ').trim();
        if (!t || t.length > 60 || BARE_DOMAIN.test(t)) return '';
        if (/[\\uD835]/.test(t)) return '';
        return t;
      }
      var titleFound = '';
      var ogTitle = document.querySelector('meta[property="og:title"], meta[name="og:title"]');
      if (ogTitle) titleFound = (ogTitle.getAttribute('content') || '').trim();
      var detailImg = document.querySelector('.detail-pic img, [class*="detail-pic"] img, .module-info-poster img');
      if (!titleFound && detailImg) {
        var altTitle = (detailImg.getAttribute('alt') || detailImg.getAttribute('title') || '').trim();
        if (altTitle && !BARE_DOMAIN.test(altTitle)) titleFound = altTitle;
      }
      if (!titleFound) {
        var titleNodes = document.querySelectorAll('.detail-title a, .detail-title strong, .module-info-heading h1, .vod-title, .play-title, h1');
        for (var ti = 0; ti < titleNodes.length && !titleFound; ti++) {
          var candidate = pickVisibleTitle(titleNodes[ti]);
          if (candidate) titleFound = candidate;
        }
      }
      if (!titleFound && document.title) {
        titleFound = document.title.trim();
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
      if (!found && detailImg) {
        found = abs(
          detailImg.currentSrc ||
          detailImg.getAttribute('src') ||
          detailImg.getAttribute('data-original') ||
          detailImg.getAttribute('data-src') ||
          ''
        );
      }
      if (!found) {
        var vids = document.querySelectorAll('video[poster]');
        for (var v = 0; v < vids.length && !found; v++) {
          found = abs(vids[v].getAttribute('poster') || '');
        }
      }
      if (!found) {
        var isPlayPage = /\\/play\\//i.test(location.pathname || '');
        var titleTokens = (titleFound || document.title || '').split(/[\\s\\-_—|《》【】\\[\\]()（）]+/).filter(function(t){ return t && t.length >= 2; }).slice(0, 3);
        var bestScore = 0;
        var nodes = document.querySelectorAll('img, a[data-original], div[data-original], [style*="background-image"]');
        for (var k = 0; k < nodes.length; k++) {
          var node = nodes[k];
          var bg = node.style && node.style.backgroundImage ? node.style.backgroundImage : '';
          var bgMatch = bg ? /url\\(([^)]+)\\)/i.exec(bg) : null;
          var cand = abs(
            (node.tagName === 'IMG' ? (node.currentSrc || node.getAttribute('src') || '') : '') ||
            node.getAttribute('data-original') ||
            node.getAttribute('data-src') ||
            node.getAttribute('data-echo') ||
            node.getAttribute('data-lazy') ||
            (bgMatch ? bgMatch[1] : '')
          );
          if (!cand) continue;
          var alt = ((node.getAttribute('alt') || '') + ' ' + (node.getAttribute('title') || '')).toLowerCase();
          var titleMatched = false;
          for (var t = 0; t < titleTokens.length; t++) {
            if (alt.indexOf(titleTokens[t].toLowerCase()) >= 0) { titleMatched = true; break; }
          }
          if (isPlayPage && !titleMatched) continue;
          var rect = node.getBoundingClientRect ? node.getBoundingClientRect() : null;
          var w = (node.naturalWidth || (rect ? rect.width : 0) || 0);
          var h = (node.naturalHeight || (rect ? rect.height : 0) || 0);
          if (w < 120 || h < 120) continue;
          var ratio = w / Math.max(1, h);
          if (ratio > 3.2 || ratio < 0.35) continue;
          var score = Math.min(w * h, 400000) * (titleMatched ? 4 : 1);
          if (score > bestScore) {
            bestScore = score;
            found = cand;
          }
        }
      }
      if ((found || titleFound) && window.ReactNativeWebView && window.ReactNativeWebView.postMessage) {
        window.ReactNativeWebView.postMessage(JSON.stringify({
          type: 'PAGE_POSTER',
          url: found,
          title: titleFound,
          pageUrl: location.href
        }));
      }
    } catch (e) {}
  }, 400);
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

export function buildShowLookupKey(pageUrl: string): string {
  if (!pageUrl) return '';
  const triple = parseEpisodeTriple(pageUrl);
  if (triple?.vodId) {
    try {
      const u = new URL(pageUrl);
      return `show::${u.hostname.toLowerCase()}::${triple.vodId}`;
    } catch {
      return `show::${triple.vodId}`;
    }
  }
  const detailMatch = /\/(?:detail|voddetail)\/(\d+)\.html/i.exec(pageUrl);
  if (detailMatch?.[1]) {
    try {
      const u = new URL(pageUrl);
      return `show::${u.hostname.toLowerCase()}::${detailMatch[1]}`;
    } catch {
      return `show::${detailMatch[1]}`;
    }
  }
  return '';
}

async function ensureCacheLoaded(): Promise<void> {
  if (cacheLoaded) return;
  if (!cacheLoadPromise) {
    cacheLoadPromise = AsyncStorage.getItem(MEDIA_CACHE_KEY)
      .then((raw) => {
        if (raw) {
          const parsed = JSON.parse(raw);
          if (parsed && typeof parsed === 'object') {
            const clean: Record<string, CachedWebMediaMeta> = {};
            for (const [k, v] of Object.entries(parsed)) {
              if (!v || typeof v !== 'object') continue;
              const rec = v as CachedWebMediaMeta;
              const posterUrl =
                typeof rec.posterUrl === 'string' && isUsablePosterUrl(rec.posterUrl)
                  ? rec.posterUrl
                  : undefined;
              const title =
                typeof rec.title === 'string' ? cleanWebMediaTitle(rec.title) || undefined : undefined;
              if (posterUrl || title) {
                clean[k] = { ...(posterUrl ? { posterUrl } : {}), ...(title ? { title } : {}) };
              }
            }
            const merged: Record<string, CachedWebMediaMeta> = { ...clean };
            for (const [k, v] of Object.entries(memoryCache)) {
              merged[k] = { ...merged[k], ...v };
            }
            memoryCache = merged;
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
    const trimmed: Record<string, CachedWebMediaMeta> = {};
    for (const k of keys.slice(keys.length - MAX_CACHE_ENTRIES)) {
      trimmed[k] = memoryCache[k]!;
    }
    memoryCache = trimmed;
  }
  AsyncStorage.setItem(MEDIA_CACHE_KEY, JSON.stringify(memoryCache)).catch(() => {});
}

export function rememberWebMediaMeta(
  pageUrl: string | null | undefined,
  meta: { posterUrl?: string | null; title?: string | null },
): CachedWebMediaMeta {
  if (!pageUrl) return {};
  const safePoster =
    meta.posterUrl && isUsablePosterUrl(meta.posterUrl, pageUrl)
      ? sanitizePosterUrl(meta.posterUrl)
      : '';
  const safeTitle = cleanWebMediaTitle(meta.title);
  if (!safePoster && !safeTitle) return {};

  const pageKey = normalizePageLookupKey(pageUrl);
  const showKey = buildShowLookupKey(pageUrl);
  let changed = false;

  for (const key of [pageKey, showKey]) {
    if (!key) continue;
    const prev = memoryCache[key] || {};
    const next: CachedWebMediaMeta = {
      ...(prev.posterUrl ? { posterUrl: prev.posterUrl } : {}),
      ...(prev.title ? { title: prev.title } : {}),
    };
    if (safePoster && next.posterUrl !== safePoster) {
      next.posterUrl = safePoster;
      changed = true;
    }
    if (safeTitle && next.title !== safeTitle) {
      next.title = safeTitle;
      changed = true;
    }
    memoryCache[key] = next;
  }

  if (changed) persistCacheSoon();
  return {
    ...(safePoster ? { posterUrl: safePoster } : {}),
    ...(safeTitle ? { title: safeTitle } : {}),
  };
}

export function rememberWebPoster(
  pageUrl: string | null | undefined,
  posterUrl: string | null | undefined,
): string {
  return rememberWebMediaMeta(pageUrl, { posterUrl }).posterUrl || '';
}

export function rememberWebTitle(
  pageUrl: string | null | undefined,
  rawTitle: string | null | undefined,
): string {
  return rememberWebMediaMeta(pageUrl, { title: rawTitle }).title || '';
}

export function getCachedWebMediaMeta(pageUrl: string | null | undefined): CachedWebMediaMeta {
  if (!pageUrl) return {};
  const pageKey = normalizePageLookupKey(pageUrl);
  const showKey = buildShowLookupKey(pageUrl);
  const pageHit = pageKey ? memoryCache[pageKey] : undefined;
  const showHit = showKey ? memoryCache[showKey] : undefined;
  const posterUrl =
    (pageHit?.posterUrl && isUsablePosterUrl(pageHit.posterUrl, pageUrl) ? pageHit.posterUrl : '') ||
    (showHit?.posterUrl && isUsablePosterUrl(showHit.posterUrl, pageUrl) ? showHit.posterUrl : '');
  const title = cleanWebMediaTitle(pageHit?.title) || cleanWebMediaTitle(showHit?.title) || '';
  return {
    ...(posterUrl ? { posterUrl } : {}),
    ...(title ? { title } : {}),
  };
}

export function getCachedWebPoster(pageUrl: string | null | undefined): string {
  return getCachedWebMediaMeta(pageUrl).posterUrl || '';
}

export function getCachedWebTitle(pageUrl: string | null | undefined): string {
  return getCachedWebMediaMeta(pageUrl).title || '';
}

function resolveCandidateUrl(raw: string | undefined, baseUrl: string, resourceBase?: string): string {
  if (!raw) return '';
  const cleaned = raw
    .trim()
    .replace(/&amp;/g, '&')
    .replace(/\\\//g, '/')
    .replace(/^['"]|['"]$/g, '');
  if (!cleaned || /^data:|^blob:|^javascript:/i.test(cleaned)) return '';
  const isAbsolute = /^(https?:)?\/\//i.test(cleaned);
  const effectiveBase = !isAbsolute && resourceBase ? resourceBase : baseUrl;
  try {
    const resolved = new URL(cleaned, effectiveBase).href;
    const safe = sanitizePosterUrl(resolved);
    return isUsablePosterUrl(safe, baseUrl) ? safe : '';
  } catch {
    return '';
  }
}

function readAttr(tag: string, attrName: string): string {
  const re = new RegExp(`\\b${attrName}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i');
  const m = re.exec(tag);
  return (m?.[1] ?? m?.[2] ?? '').trim();
}

function stripTags(htmlFragment: string): string {
  return htmlFragment.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
}

function extractTitleTokens(title: string | undefined): string[] {
  if (!title) return [];
  return title
    .split(/[\s\-_—|《》【】\[\]()（）,，:：·]+/)
    .map((s) => s.trim().toLowerCase())
    .filter((s) => s.length >= 2)
    .slice(0, 3);
}

/**
 * 动态发现站点 LazyImageLoader 对应的图床 CDN 域名（如 kkys20 等站点通过
 * `resourceDomainChecker.js` 把 `/vod1/vod/cover/...` 拼到 `https://vres.xxx.com`）。
 */
async function discoverResourceBaseUrl(html: string): Promise<string> {
  const loaderMatch =
    /<script[^>]+src=["'](https?:\/\/[^"']+\/)LazyImageLoader[^"']*\.js[^"']*["']/i.exec(html);
  if (!loaderMatch?.[1]) return '';
  const scriptDir = loaderMatch[1];
  const cachedPromise = resourceBaseCache.get(scriptDir);
  if (cachedPromise) return cachedPromise;

  const task = (async (): Promise<string> => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4500);
    try {
      const res = await fetch(`${scriptDir}resourceDomainChecker.js`, {
        method: 'GET',
        credentials: 'omit',
        signal: controller.signal,
        headers: { 'User-Agent': MOBILE_USER_AGENT },
      });
      if (!res.ok) return '';
      const js = await res.text();
      const domainsBlock = /domains\s*:\s*\[([\s\S]*?)\]/i.exec(js)?.[1] || '';
      const urls = Array.from(domainsBlock.matchAll(/["'](https?:\/\/[^"']+)["']/g))
        .map((m) => m[1]!)
        .filter(Boolean);
      if (urls.length === 0) return '';
      const domainHost = urls.find((u) => !/^https?:\/\/\d+\.\d+\.\d+\.\d+/i.test(u));
      return domainHost || urls[0]!;
    } catch {
      return '';
    } finally {
      clearTimeout(timer);
    }
  })();

  resourceBaseCache.set(scriptDir, task);
  return task;
}

function extractTitleFromHtml(html: string): string {
  if (!html) return '';

  // 1. OpenGraph / Twitter Card 标题
  const ogPatterns = [
    /<meta[^>]+(?:property|name)=["'](?:og:title|twitter:title)["'][^>]+content=["']([^"']+)["']/i,
    /<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["'](?:og:title|twitter:title)["']/i,
  ];
  for (const re of ogPatterns) {
    const cleaned = cleanWebMediaTitle(re.exec(html)?.[1]);
    if (cleaned) return cleaned;
  }

  // 2. 主海报容器的 img[alt]（如 kkys20 详情页 <div class="detail-pic"><img alt="狂飙2023" ...>）
  const detailPicBlock =
    /<div[^>]+class=["'][^"']*\b(?:detail-pic|vod-pic|poster-pic|module-info-poster)\b[^"']*["'][^>]*>([\s\S]{0,600}?)<\/div>/i.exec(
      html,
    );
  if (detailPicBlock?.[1]) {
    const imgTag = /<img\b[^>]*>/i.exec(detailPicBlock[1])?.[0] || '';
    if (imgTag) {
      const fromAlt = cleanWebMediaTitle(readAttr(imgTag, 'alt') || readAttr(imgTag, 'title'));
      if (fromAlt) return fromAlt;
    }
  }

  // 3. 明确的剧集标题容器（跳过站点防爬花体文字和隐藏节点）
  const titleContainerRe =
    /<div[^>]+class=["'][^"']*\b(?:detail-title|module-info-heading|vod-title|play-title)\b[^"']*["'][^>]*>([\s\S]{0,500}?)<\/div>/gi;
  let containerMatch: RegExpExecArray | null;
  while ((containerMatch = titleContainerRe.exec(html)) !== null) {
    const inner = containerMatch[1] || '';
    const subTags = inner.matchAll(/<(?:a|strong|h1|h2|span)\b[^>]*>([\s\S]{1,160}?)<\/(?:a|strong|h1|h2|span)>/gi);
    for (const sub of subTags) {
      if (/display\s*:\s*none/i.test(sub[0])) continue;
      const cleaned = cleanWebMediaTitle(stripTags(sub[1] || ''));
      if (cleaned) return cleaned;
    }
    const whole = cleanWebMediaTitle(stripTags(inner));
    if (whole) return whole;
  }

  // 4. <h1>
  const h1Match = /<h1\b[^>]*>([\s\S]{1,160}?)<\/h1>/i.exec(html);
  if (h1Match?.[1]) {
    const cleaned = cleanWebMediaTitle(stripTags(h1Match[1]));
    if (cleaned) return cleaned;
  }

  // 5. <title>（自动剥离「-高清免费在线观看-可可影视」等站点后缀）
  const titleTag = /<title[^>]*>([\s\S]{1,220}?)<\/title>/i.exec(html)?.[1] || '';
  return cleanWebMediaTitle(titleTag);
}

function extractPosterFromHtml(
  html: string,
  baseUrl: string,
  recordTitle?: string,
  resourceBase?: string,
  isPlayPage = false,
): string {
  if (!html) return '';

  // 1. OpenGraph / Twitter Card / image_src meta
  const metaPatterns = [
    /<meta[^>]+(?:property|name)=["'](?:og:image(?::secure_url)?|twitter:image)["'][^>]+content=["']([^"']+)["']/i,
    /<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["'](?:og:image(?::secure_url)?|twitter:image)["']/i,
    /<link[^>]+rel=["']image_src["'][^>]+href=["']([^"']+)["']/i,
  ];
  for (const re of metaPatterns) {
    const match = re.exec(html);
    const resolved = resolveCandidateUrl(match?.[1], baseUrl, resourceBase);
    if (resolved) return resolved;
  }

  // 2. 明确的主影片海报容器（如 kkys20 等站的 <div class="detail-pic"><img data-original="...">）
  const detailPicBlock =
    /<div[^>]+class=["'][^"']*\b(?:detail-pic|vod-pic|poster-pic|module-info-poster)\b[^"']*["'][^>]*>([\s\S]{0,600}?)<\/div>/i.exec(
      html,
    );
  if (detailPicBlock?.[1]) {
    const imgTag = /<img\b[^>]*>/i.exec(detailPicBlock[1])?.[0] || '';
    if (imgTag) {
      const raw =
        readAttr(imgTag, 'data-original') ||
        readAttr(imgTag, 'data-src') ||
        readAttr(imgTag, 'data-echo') ||
        readAttr(imgTag, 'data-lazy') ||
        readAttr(imgTag, 'src');
      const resolved = resolveCandidateUrl(raw, baseUrl, resourceBase);
      if (resolved) return resolved;
    }
  }

  // 3. JSON-LD "image" 或播放器脚本内 vod_pic / poster 字段
  const scriptPicPatterns = [
    /["']vod_pic["']\s*:\s*["']([^"']+)["']/i,
    /["'](?:poster|cover|pic_url)["']\s*:\s*["'](https?:\\?\/\\?\/[^"']+\.(?:jpg|jpeg|webp|png)[^"']*)["']/i,
    /<video[^>]+poster=["']([^"']+)["']/i,
  ];
  for (const re of scriptPicPatterns) {
    const match = re.exec(html);
    const resolved = resolveCandidateUrl(match?.[1], baseUrl, resourceBase);
    if (resolved) return resolved;
  }

  // 4. 逐标签解析 <img> / <a data-original> / <div data-original> / background-image；
  //    在 /play/ 页上必须命中当前影片标题，避免误抓取页面底部「相关推荐」里的其它影片封面。
  const pageTitleText = /<title[^>]*>([^<]+)<\/title>/i.exec(html)?.[1] || '';
  const titleTokens = Array.from(
    new Set([...extractTitleTokens(recordTitle), ...extractTitleTokens(pageTitleText)]),
  );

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

    const candidate = resolveCandidateUrl(rawCandidate, baseUrl, resourceBase);
    if (!candidate) continue;

    const altText = `${readAttr(tag, 'alt')} ${readAttr(tag, 'title')}`.toLowerCase();
    const className = readAttr(tag, 'class').toLowerCase();
    const titleMatched = titleTokens.some((tok) => altText.includes(tok));

    if (isPlayPage && !titleMatched) continue;

    let score = 10;
    if (readAttr(tag, 'data-original') || readAttr(tag, 'data-src')) score += 15;
    if (/poster|cover|detail|vod|pic|thumb|movie|film|lazyload/.test(className)) score += 20;
    if (/\.(jpg|jpeg|webp)(\?|$)/i.test(candidate)) score += 12;
    if (titleMatched) score += 80;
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

  return bestScore >= 25 ? bestUrl : '';
}

function buildCandidatePages(targetPage: string): { url: string; isPlayPage: boolean }[] {
  const pages: { url: string; isPlayPage: boolean }[] = [];
  const triple = parseEpisodeTriple(targetPage);
  const pathLower = targetPage.toLowerCase();
  const isPlay = pathLower.includes('/play/');

  // 对 /play/<vodId>-<src>-<ep>.html 优先拉取同剧详情页（详情页必然含主影片 detail-pic 海报与准确剧名）
  if (isPlay && triple?.vodId) {
    try {
      const origin = new URL(targetPage).origin;
      pages.push({ url: `${origin}/detail/${triple.vodId}.html`, isPlayPage: false });
      pages.push({ url: `${origin}/voddetail/${triple.vodId}.html`, isPlayPage: false });
    } catch {}
  }

  pages.push({ url: targetPage, isPlayPage: isPlay });
  return pages;
}

async function fetchHtmlMediaMeta(
  pageUrl: string,
  hintTitle: string | undefined,
  isPlayPage: boolean,
): Promise<CachedWebMediaMeta> {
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
    if (!res.ok) return {};
    const html = (await res.text()).slice(0, 1_200_000);
    const title = extractTitleFromHtml(html);
    const resourceBase = await discoverResourceBaseUrl(html);
    const posterUrl = extractPosterFromHtml(
      html,
      res.url || pageUrl,
      title || hintTitle,
      resourceBase,
      isPlayPage,
    );
    return {
      ...(posterUrl ? { posterUrl } : {}),
      ...(title ? { title } : {}),
    };
  } catch {
    return {};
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

export async function resolveWebMediaForPage(
  targetPage: string | null | undefined,
  options?: { hintTitle?: string; forceRefresh?: boolean },
): Promise<CachedWebMediaMeta> {
  if (!targetPage || !/^https?:\/\//i.test(targetPage)) return {};
  await ensureCacheLoaded();

  const cached = getCachedWebMediaMeta(targetPage);
  if (!options?.forceRefresh && cached.posterUrl && cached.title) {
    return cached;
  }

  const lookupKey = buildShowLookupKey(targetPage) || normalizePageLookupKey(targetPage);
  if (!options?.forceRefresh) {
    const existingPromise = inFlightByPage.get(lookupKey);
    if (existingPromise) return existingPromise;
  }

  const task = (async (): Promise<CachedWebMediaMeta> => {
    try {
      const merged: CachedWebMediaMeta = {
        ...(!options?.forceRefresh && cached.posterUrl ? { posterUrl: cached.posterUrl } : {}),
        ...(cached.title ? { title: cached.title } : {}),
      };
      const candidatePages = buildCandidatePages(targetPage);
      for (const candidate of candidatePages) {
        if (merged.posterUrl && merged.title) break;
        const extracted = await fetchHtmlMediaMeta(
          candidate.url,
          merged.title || options?.hintTitle,
          candidate.isPlayPage,
        );
        if (!merged.posterUrl && extracted.posterUrl) merged.posterUrl = extracted.posterUrl;
        if (!merged.title && extracted.title) merged.title = extracted.title;
      }
      if (merged.posterUrl || merged.title) {
        rememberWebMediaMeta(targetPage, merged);
      }
      return merged;
    } finally {
      inFlightByPage.delete(lookupKey);
    }
  })();

  inFlightByPage.set(lookupKey, task);
  return task;
}

export async function resolveWebPosterForRecord(
  record: WatchRecord,
  options?: { forceRefresh?: boolean },
): Promise<string | null> {
  const targetPage = record.episodePageUrl || record.pageUrl || '';
  if (!options?.forceRefresh && isUsablePosterUrl(record.posterUrl, targetPage)) {
    return sanitizePosterUrl(record.posterUrl);
  }
  const meta = await resolveWebMediaForPage(targetPage, {
    hintTitle: record.title,
    forceRefresh: options?.forceRefresh,
  });
  return meta.posterUrl || null;
}

/**
 * 批量解析观看记录的「真实网页封面 + 真实影视剧名」：
 * - 按剧集（showKey）合并请求，同一部剧的多集只发一次网络请求；
 * - 并发上限 4，兼顾影院首页与完整观看历史页的速度与稳定性；
 * - 提供 retryRecordPoster 供图片加载失败时自动绕过旧链接重试。
 */
export function preloadWebPosterCache(): Promise<void> {
  return ensureCacheLoaded();
}

export function useCinemaRecordMedia(records: readonly (WatchRecord | undefined)[]): {
  posters: Record<string, string>;
  titles: Record<string, string>;
  retryRecordPoster: (record: WatchRecord) => void;
} {
  const [posters, setPosters] = useState<Record<string, string>>(() => {
    const initial: Record<string, string> = {};
    for (const rec of records) {
      if (!rec) continue;
      const targetPage = rec.episodePageUrl || rec.pageUrl || '';
      const cached = getCachedWebMediaMeta(targetPage);
      const usable =
        cached.posterUrl ||
        (isUsablePosterUrl(rec.posterUrl, targetPage) ? sanitizePosterUrl(rec.posterUrl) : '');
      if (usable) initial[rec.id] = usable;
    }
    return initial;
  });
  const [titles, setTitles] = useState<Record<string, string>>(() => {
    const initial: Record<string, string> = {};
    for (const rec of records) {
      if (!rec) continue;
      const targetPage = rec.episodePageUrl || rec.pageUrl || '';
      const cached = getCachedWebMediaMeta(targetPage);
      if (cached.title) initial[rec.id] = cached.title;
    }
    return initial;
  });

  const signature = records
    .filter((r): r is WatchRecord => Boolean(r))
    .map((r) => `${r.id}:${r.title || ''}:${r.posterUrl || ''}:${r.episodePageUrl || r.pageUrl || ''}`)
    .join('|');

  const [reconnectTick, setReconnectTick] = useState(0);

  useEffect(() => {
    const sub = DeviceEventEmitter.addListener('SYNC_NETWORK_RECONNECTED', () => {
      setReconnectTick((t) => t + 1);
    });
    return () => sub.remove();
  }, []);

  useEffect(() => {
    const valid = records.filter((r): r is WatchRecord => Boolean(r));
    if (valid.length === 0) return undefined;

    let cancelled = false;
    void (async () => {
      await ensureCacheLoaded();
      if (cancelled) return;

      const immediatePosters: Record<string, string> = {};
      const immediateTitles: Record<string, string> = {};
      const groupsToFetch = new Map<string, { targetPage: string; hintTitle?: string; recs: WatchRecord[] }>();

      for (const rec of valid) {
        const targetPage = rec.episodePageUrl || rec.pageUrl || '';
        const cached = getCachedWebMediaMeta(targetPage);

        const usablePoster =
          cached.posterUrl ||
          (isUsablePosterUrl(rec.posterUrl, targetPage) ? sanitizePosterUrl(rec.posterUrl) : '');
        if (usablePoster) {
          immediatePosters[rec.id] = usablePoster;
        }

        const needTitle = isPlaceholderMediaTitle(rec.title, rec.domain, rec.episodeLabel);
        if (cached.title) {
          immediateTitles[rec.id] = cached.title;
        }

        const missingPoster = !usablePoster;
        const missingTitle = needTitle && !cached.title;
        if ((missingPoster || missingTitle) && targetPage && /^https?:\/\//i.test(targetPage)) {
          const groupKey = buildShowLookupKey(targetPage) || normalizePageLookupKey(targetPage);
          const existing = groupsToFetch.get(groupKey);
          if (existing) {
            existing.recs.push(rec);
          } else {
            groupsToFetch.set(groupKey, {
              targetPage,
              hintTitle: needTitle ? undefined : rec.title,
              recs: [rec],
            });
          }
        }
      }

      if (!cancelled) {
        if (Object.keys(immediatePosters).length > 0) {
          setPosters((prev) => ({ ...prev, ...immediatePosters }));
        }
        if (Object.keys(immediateTitles).length > 0) {
          setTitles((prev) => ({ ...prev, ...immediateTitles }));
        }
      }

      if (groupsToFetch.size === 0) return;

      const queue = Array.from(groupsToFetch.values());
      const workerCount = Math.min(MAX_CONCURRENT_FETCHES, queue.length);
      let cursor = 0;

      const runWorker = async () => {
        while (cursor < queue.length && !cancelled) {
          const batch = queue[cursor++];
          if (!batch) break;
          const resolved = await resolveWebMediaForPage(batch.targetPage, {
            hintTitle: batch.hintTitle,
          });
          if (cancelled) return;
          if (resolved.posterUrl) {
            setPosters((prev) => {
              let changed = false;
              const next = { ...prev };
              for (const rec of batch.recs) {
                if (next[rec.id] !== resolved.posterUrl) {
                  next[rec.id] = resolved.posterUrl!;
                  changed = true;
                }
              }
              return changed ? next : prev;
            });
          }
          if (resolved.title) {
            setTitles((prev) => {
              let changed = false;
              const next = { ...prev };
              for (const rec of batch.recs) {
                if (next[rec.id] !== resolved.title) {
                  next[rec.id] = resolved.title!;
                  changed = true;
                }
              }
              return changed ? next : prev;
            });
          }
        }
      };

      await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
    })();

    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- signature captures all relevant record fields
  }, [signature, reconnectTick]);

  const retryRecordPoster = useCallback((record: WatchRecord) => {
    const targetPage = record.episodePageUrl || record.pageUrl || '';
    if (!targetPage || !/^https?:\/\//i.test(targetPage)) return;
    void resolveWebMediaForPage(targetPage, {
      hintTitle: record.title,
      forceRefresh: true,
    }).then((resolved) => {
      if (resolved.posterUrl) {
        setPosters((prev) =>
          prev[record.id] === resolved.posterUrl ? prev : { ...prev, [record.id]: resolved.posterUrl! },
        );
      }
      if (resolved.title) {
        setTitles((prev) =>
          prev[record.id] === resolved.title ? prev : { ...prev, [record.id]: resolved.title! },
        );
      }
    });
  }, []);

  return { posters, titles, retryRecordPoster };
}

/**
 * 兼容旧接口：仅返回封面图映射。
 */
export function useCinemaRecordPosters(
  records: readonly (WatchRecord | undefined)[],
): Record<string, string> {
  return useCinemaRecordMedia(records).posters;
}

/**
 * 为放映厅（普通播放器 / 全屏播放器 / 选集抽屉）实时解析真实影视剧名，
 * 替代 `kkys20.com` 等站点域名。
 */
export function useWebMediaTitle(
  pageUrl: string | null | undefined,
  customTitle?: string | null,
): string {
  const cleanCustom =
    customTitle && !isPlaceholderMediaTitle(customTitle) ? cleanWebMediaTitle(customTitle) || customTitle.trim() : '';

  const [resolvedByPage, setResolvedByPage] = useState<{ page: string; title: string }>({
    page: pageUrl || '',
    title: cleanCustom || getCachedWebTitle(pageUrl),
  });

  useEffect(() => {
    if (cleanCustom) return undefined;
    if (!pageUrl || !/^https?:\/\//i.test(pageUrl)) return undefined;

    let cancelled = false;
    void (async () => {
      await ensureCacheLoaded();
      if (cancelled) return;
      const hit = getCachedWebTitle(pageUrl);
      if (hit) {
        setResolvedByPage({ page: pageUrl, title: hit });
        return;
      }
      const meta = await resolveWebMediaForPage(pageUrl);
      if (!cancelled && meta.title) {
        setResolvedByPage({ page: pageUrl, title: meta.title });
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [pageUrl, cleanCustom]);

  if (cleanCustom) return cleanCustom;
  if (!pageUrl) return '';
  if (resolvedByPage.page === pageUrl && resolvedByPage.title) return resolvedByPage.title;
  return getCachedWebTitle(pageUrl);
}

/**
 * 为全局悬浮窗等单媒体卡片同时解析真实剧名与封面图 URL（复用观看历史同一套缓存与抓取器）。
 */
export function useWebMediaInfo(
  pageUrl: string | null | undefined,
  customTitle?: string | null,
): { title: string; posterUrl: string; retryPoster: () => void } {
  const cleanCustom =
    customTitle && !isPlaceholderMediaTitle(customTitle)
      ? cleanWebMediaTitle(customTitle) || customTitle.trim()
      : '';

  const [resolved, setResolved] = useState<{ page: string; title: string; posterUrl: string }>({
    page: pageUrl || '',
    title: cleanCustom || getCachedWebTitle(pageUrl),
    posterUrl: getCachedWebPoster(pageUrl),
  });

  const [reconnectTick, setReconnectTick] = useState(0);
  useEffect(() => {
    const sub = DeviceEventEmitter.addListener('SYNC_NETWORK_RECONNECTED', () => {
      setReconnectTick((t) => t + 1);
    });
    return () => sub.remove();
  }, []);

  useEffect(() => {
    if (!pageUrl || !/^https?:\/\//i.test(pageUrl)) return undefined;

    let cancelled = false;
    void (async () => {
      await ensureCacheLoaded();
      if (cancelled) return;
      const cachedTitle = cleanCustom || getCachedWebTitle(pageUrl);
      const cachedPoster = getCachedWebPoster(pageUrl);
      if (cachedTitle && isUsablePosterUrl(cachedPoster)) {
        setResolved({ page: pageUrl, title: cachedTitle, posterUrl: cachedPoster });
        return;
      }
      if (cachedTitle || isUsablePosterUrl(cachedPoster)) {
        setResolved({
          page: pageUrl,
          title: cachedTitle,
          posterUrl: isUsablePosterUrl(cachedPoster) ? cachedPoster : '',
        });
      }
      const meta = await resolveWebMediaForPage(pageUrl, { hintTitle: cleanCustom || undefined });
      if (!cancelled) {
        setResolved({
          page: pageUrl,
          title: cleanCustom || meta.title || cachedTitle,
          posterUrl: isUsablePosterUrl(meta.posterUrl) ? meta.posterUrl! : cachedPoster,
        });
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [pageUrl, cleanCustom, reconnectTick]);

  const retryPoster = useCallback(() => {
    if (!pageUrl || !/^https?:\/\//i.test(pageUrl)) return;
    void resolveWebMediaForPage(pageUrl, {
      hintTitle: cleanCustom || undefined,
      forceRefresh: true,
    }).then((meta) => {
      if (isUsablePosterUrl(meta.posterUrl)) {
        setResolved((prev) => ({
          page: pageUrl,
          title: cleanCustom || meta.title || prev.title,
          posterUrl: meta.posterUrl!,
        }));
      }
    });
  }, [pageUrl, cleanCustom]);

  const cachedTitle = getCachedWebTitle(pageUrl);
  const cachedPoster = getCachedWebPoster(pageUrl);
  const samePage = resolved.page === (pageUrl || '');
  return {
    title: cleanCustom || (samePage && resolved.title ? resolved.title : cachedTitle),
    posterUrl:
      samePage && isUsablePosterUrl(resolved.posterUrl)
        ? resolved.posterUrl
        : isUsablePosterUrl(cachedPoster)
          ? cachedPoster
          : '',
    retryPoster,
  };
}
