// --- START OF FILE src/hooks/browser/skipIntroOutroLogic.ts ---
// ============================================================================
// Sync Cinema V1.1 — 自定义跳过片头 / 片尾（纯逻辑模块）
//
// 设计原则（与 watchHistoryLogic.js 保持一致）：
//   · 零 React / 零原生依赖，可直接被 Node ESM 单测 import；
//   · 所有函数纯函数化（相同输入 → 相同输出，无副作用、无全局可变状态）；
//   · 输入校验与秒数换算集中在此，UI 层只负责展示与调用；
//   · 剧集标识复用 parseEpisodeTriple 的「剧集三元组」语义（vodId + sourceId），
//     绝不使用临时 m3u8 媒体 URL 作为唯一标识（换 CDN 即失效）。
//
// 术语：
//   · intro（片头）：视频开头需要跳过的时长（秒）。
//   · outro（片尾）：视频结尾前需要展示「跳过片尾」按钮的窗口时长（秒）。
//   · showKey：一部剧（同一 vodId + sourceId）的稳定标识，同剧所有集共享设置。
//   · ownerKey：账号隔离标识（userId），不同账号设置互不可见。
// ============================================================================

// ---------------------------------------------------------------------------
// 常量
// ---------------------------------------------------------------------------

/** 存储 Key 前缀（按 owner 隔离，与观看历史命名空间区分） */
export interface SkipSettings {
  introEnabled: boolean;
  introSeconds: number;
  outroEnabled: boolean;
  outroSeconds: number;
}

export type SkipSettingsTable = Record<string, SkipSettings>;
interface SkipButtonInput {
  settings?: unknown;
  currentTime?: unknown;
  duration?: unknown;
}

export const SKIP_SETTINGS_KEY_PREFIX = '@sync_cinema_skip_v1_';

/** 片头 / 片尾秒数上限（24 小时）。超过视为非法输入，避免 Infinity / 天文数字。 */
export const SKIP_MAX_SECONDS = 24 * 60 * 60;

/** 分钟输入上限（与秒数上限一致：1440 分钟 = 24 小时） */
export const SKIP_MAX_MINUTES = 24 * 60;

/** 片尾窗口最小有效值（秒）。小于等于 0 视为「未启用片尾」。 */
export const SKIP_MIN_OUTRO_SECONDS = 1;

/** 片头最小有效值（秒）。0 表示「不跳过片头」。 */
export const SKIP_MIN_INTRO_SECONDS = 0;

/** 片头自动跳过的「安全余量」（秒）：仅当当前播放位置仍落在片头区间内才跳。 */
export const INTRO_SKIP_TOLERANCE_SECONDS = 0.5;

/** 片尾按钮判定容差（秒）：避免浮点抖动导致按钮闪烁。 */
export const OUTRO_WINDOW_TOLERANCE_SECONDS = 0.25;

// ---------------------------------------------------------------------------
// 存储 Key
// ---------------------------------------------------------------------------

/**
 * 构建按 owner 隔离的存储 Key。
 * 无 owner（未登录）时返回 null —— 调用方必须跳过读写，绝不回退到全局 Key，
 * 避免跨账号泄漏（与 BrowserSessionContext.buildLastUrlKey 的安全策略一致）。
 *
 * @param {string|null|undefined} userId
 * @returns {string|null}
 */
export function buildSkipSettingsKey(userId: unknown) {
  if (typeof userId !== 'string' || !userId) return null;
  return `${SKIP_SETTINGS_KEY_PREFIX}${userId}`;
}

// ---------------------------------------------------------------------------
// 输入校验与秒数换算
// ---------------------------------------------------------------------------

/**
 * 将「分钟 + 秒」自由输入换算为总秒数。
 *
 * 校验规则（任一不满足 → 返回 { ok:false, reason }）：
 *   · 分钟 / 秒必须是有限数字（拒绝 NaN / Infinity / -Infinity）；
 *   · 分钟、秒均不得为负；
 *   · 秒必须 < 60（60 秒应进位到分钟，避免「0 分 90 秒」这类歧义输入）；
 *   · 总秒数不得超过 SKIP_MAX_SECONDS（24 小时）。
 *
 * 空字符串 / null / undefined 视为 0（允许用户只填分钟或只填秒）。
 *
 * @param {number|string|null|undefined} minutes
 * @param {number|string|null|undefined} seconds
 * @returns {{ ok: boolean, totalSeconds: number, reason?: string }}
 */
export function parseDurationInput(minutes: unknown, seconds: unknown) {
  const m = toFiniteNumber(minutes);
  const s = toFiniteNumber(seconds);

  if (m === null) return { ok: false, totalSeconds: 0, reason: 'INVALID_MINUTES' };
  if (s === null) return { ok: false, totalSeconds: 0, reason: 'INVALID_SECONDS' };
  if (m < 0) return { ok: false, totalSeconds: 0, reason: 'NEGATIVE_MINUTES' };
  if (s < 0) return { ok: false, totalSeconds: 0, reason: 'NEGATIVE_SECONDS' };
  if (s >= 60) return { ok: false, totalSeconds: 0, reason: 'SECONDS_OUT_OF_RANGE' };
  if (m > SKIP_MAX_MINUTES) return { ok: false, totalSeconds: 0, reason: 'MINUTES_TOO_LARGE' };

  const total = Math.floor(m) * 60 + Math.floor(s);
  if (total > SKIP_MAX_SECONDS) {
    return { ok: false, totalSeconds: 0, reason: 'TOTAL_TOO_LARGE' };
  }
  return { ok: true, totalSeconds: total };
}

/**
 * 把总秒数拆回「分钟 + 秒」，供 UI 回填输入框。
 *
 * @param {number} totalSeconds
 * @returns {{ minutes: number, seconds: number }}
 */
export function splitDuration(totalSeconds: unknown) {
  const safe = toFiniteNumber(totalSeconds);
  if (safe === null || safe <= 0) return { minutes: 0, seconds: 0 };
  const clamped = Math.min(Math.floor(safe), SKIP_MAX_SECONDS);
  return {
    minutes: Math.floor(clamped / 60),
    seconds: clamped % 60,
  };
}

/**
 * 将数字 / 数字字符串转为有限数字；空值返回 0；非法返回 null。
 * 注意：空字符串视为 0（用户清空输入框 = 0），但 "abc" 视为非法。
 *
 * @param {any} v
 * @returns {number|null}
 */
function toFiniteNumber(v: unknown) {
  if (v === null || v === undefined) return 0;
  if (typeof v === 'string') {
    const trimmed = v.trim();
    if (trimmed === '') return 0;
    const n = Number(trimmed);
    return Number.isFinite(n) ? n : null;
  }
  if (typeof v === 'number') {
    return Number.isFinite(v) ? v : null;
  }
  return null;
}

// ---------------------------------------------------------------------------
// 剧集标识（showKey）
// ---------------------------------------------------------------------------

/**
 * 从播放页 URL 解析「剧集三元组」（与 watchHistoryLogic.parseEpisodeTriple 同规则）。
 * 内联最小实现，保持本模块零依赖。
 *
 * @param {string} pageUrl
 * @returns {{ vodId: string, sourceId: string, episodeId: number } | null}
 */
export function parseEpisodeTriple(pageUrl: unknown) {
  if (typeof pageUrl !== 'string' || !pageUrl) return null;
  let pathname = pageUrl;
  try {
    pathname = new URL(pageUrl).pathname;
  } catch {
    // 允许传入纯 pathname
  }
  const m = /\/play\/(\d+)-(\d+)-(\d+)\.html/i.exec(pathname);
  if (!m) return null;
  return { vodId: m[1]!, sourceId: m[2]!, episodeId: Number(m[3]) };
}

/**
 * 构建「一部剧」的稳定标识（同剧所有集共享）。
 *
 * 优先级：
 *   ① 播放页 URL 能解析出三元组 → `show:<vodId>:<sourceId>`（与集数无关，跨集共享）；
 *   ② 无法解析 → 返回 null（调用方应安全降级：不持久化 / 不自动跳过）。
 *
 * ⚠️ 绝不使用临时 m3u8 媒体 URL 作为标识：换 CDN / 换清晰度即失效。
 *
 * @param {string} pageUrl 播放页 URL（如 https://site/play/123-1-700596.html）
 * @returns {string|null}
 */
export function buildShowKey(pageUrl: unknown) {
  const triple = parseEpisodeTriple(pageUrl);
  if (!triple) return null;
  return `show:${triple.vodId}:${triple.sourceId}`;
}

// ---------------------------------------------------------------------------
// 设置规范化
// ---------------------------------------------------------------------------

/**
 * 默认设置（全部关闭，秒数为 0）。
 * @returns {{ introEnabled: boolean, introSeconds: number, outroEnabled: boolean, outroSeconds: number }}
 */
export function createDefaultSkipSettings(): SkipSettings {
  return {
    introEnabled: false,
    introSeconds: 0,
    outroEnabled: false,
    outroSeconds: 0,
  };
}

/**
 * 规范化一条设置记录（来自磁盘 / 用户输入），保证字段类型与取值范围安全。
 * 非法字段回退到默认值，绝不抛异常。
 *
 * @param {any} raw
 * @returns {{ introEnabled: boolean, introSeconds: number, outroEnabled: boolean, outroSeconds: number }}
 */
export function normalizeSkipSettings(raw: unknown): SkipSettings {
  const base = createDefaultSkipSettings();
  if (!raw || typeof raw !== 'object') return base;

  const introSeconds = clampSeconds((raw as Partial<Record<keyof SkipSettings, unknown>>).introSeconds, SKIP_MIN_INTRO_SECONDS);
  const outroSeconds = clampSeconds((raw as Partial<Record<keyof SkipSettings, unknown>>).outroSeconds, 0);

  return {
    // 只有「启用 + 秒数有效」才算真正启用，避免「开关开着但秒数为 0」的歧义态
    introEnabled: (raw as Partial<Record<keyof SkipSettings, unknown>>).introEnabled === true && introSeconds > SKIP_MIN_INTRO_SECONDS,
    introSeconds,
    outroEnabled: (raw as Partial<Record<keyof SkipSettings, unknown>>).outroEnabled === true && outroSeconds >= SKIP_MIN_OUTRO_SECONDS,
    outroSeconds,
  };
}

/**
 * 把任意值夹到 [min, SKIP_MAX_SECONDS] 的整数区间；非法值返回 0。
 *
 * @param {any} v
 * @param {number} min
 * @returns {number}
 */
function clampSeconds(v: unknown, min: number) {
  const n = toFiniteNumber(v);
  if (n === null || n <= 0) return 0;
  const floored = Math.floor(n);
  if (floored < min) return 0;
  return Math.min(floored, SKIP_MAX_SECONDS);
}

// ---------------------------------------------------------------------------
// 片头手动跳过按钮判定
// ---------------------------------------------------------------------------

/**
 * 决定「是否应展示『跳过片头』按钮」。
 *
 * 与片尾按钮完全对称：本函数只决定「是否展示」，绝不自动 seek。
 * 用户点击后由 UI 层执行一次 seek 到 introSeconds（见 cinema.js handleSkipIntro）。
 *
 * 规则：
 *   · 片头未启用 / 秒数无效（<= 0）→ 不展示；
 *   · 时长未知（<= 0）→ 不展示（无法判断是否已越过片头）；
 *   · 片头时长必须小于总时长（否则会把整集跳完）→ 不展示；
 *   · 当前播放位置 <= introSeconds + 容差 → 处于片头区间，展示；
 *   · 否则（已越过片头）不展示。
 *
 * 说明：本函数不感知「续播 / 同步」状态。历史续播位置由续播逻辑单独处理，
 * 同步模式下的点击权限由 UI 层（cinema.js）在点击时判断，避免把控制权限
 * 耦合进纯展示判定。
 *
 * @param {object} params
 * @param {object} params.settings 规范化后的设置
 * @param {number} params.currentTime 当前播放位置（秒）
 * @param {number} params.duration 视频总时长（秒）
 * @returns {{ visible: boolean, seekTo: number, reason: string }}
 */
export function decideIntroButton({ settings, currentTime, duration }: SkipButtonInput = {}) {
  const hidden = (reason: string) => ({ visible: false, seekTo: 0, reason });

  const s = normalizeSkipSettings(settings);
  if (!s.introEnabled || s.introSeconds <= 0) return hidden('INTRO_DISABLED');

  const dur = toFiniteNumber(duration);
  if (dur === null || dur <= 0) return hidden('DURATION_UNKNOWN');

  // 片头区间不得覆盖整集（否则一开播就显示按钮且跳完整集）
  if (s.introSeconds >= dur - 1) return hidden('INTRO_EXCEEDS_DURATION');

  const cur = toFiniteNumber(currentTime);
  if (cur === null) return hidden('INVALID_CURRENT_TIME');

  // 处于片头区间（含容差）→ 展示按钮
  if (cur <= s.introSeconds + INTRO_SKIP_TOLERANCE_SECONDS) {
    return { visible: true, seekTo: s.introSeconds, reason: 'IN_INTRO_WINDOW' };
  }
  return hidden('PAST_INTRO_WINDOW');
}

// ---------------------------------------------------------------------------
// 片尾手动跳过按钮判定
// ---------------------------------------------------------------------------

/**
 * 决定「是否应展示『跳过片尾』按钮」。
 *
 * 规则：
 *   · 片尾未启用 / 秒数无效 → 不展示；
 *   · 时长未知（<= 0）→ 不展示（无法计算窗口）；
 *   · 当前播放位置 >= duration - outroSeconds → 进入片尾窗口，展示；
 *   · 否则不展示。
 *
 * 注意：本函数只决定「是否展示」，绝不自动跳集。点击行为由 UI 层调用
 * 现有「结束本集」流程（markCompleted + 手动切集），不在此处触发。
 *
 * @param {object} params
 * @param {object} params.settings 规范化后的设置
 * @param {number} params.currentTime 当前播放位置（秒）
 * @param {number} params.duration 视频总时长（秒）
 * @returns {{ visible: boolean, windowStart: number, reason: string }}
 */
export function decideOutroButton({ settings, currentTime, duration }: SkipButtonInput = {}) {
  const hidden = (reason: string) => ({ visible: false, windowStart: 0, reason });

  const s = normalizeSkipSettings(settings);
  if (!s.outroEnabled || s.outroSeconds < SKIP_MIN_OUTRO_SECONDS) return hidden('OUTRO_DISABLED');

  const dur = toFiniteNumber(duration);
  if (dur === null || dur <= 0) return hidden('DURATION_UNKNOWN');

  // 片尾窗口不得覆盖整集（否则一开播就显示按钮）
  if (s.outroSeconds >= dur) return hidden('OUTRO_EXCEEDS_DURATION');

  const cur = toFiniteNumber(currentTime);
  if (cur === null) return hidden('INVALID_CURRENT_TIME');

  const windowStart = dur - s.outroSeconds;
  if (cur >= windowStart - OUTRO_WINDOW_TOLERANCE_SECONDS) {
    return { visible: true, windowStart, reason: 'IN_OUTRO_WINDOW' };
  }
  return hidden('BEFORE_OUTRO_WINDOW');
}

// ---------------------------------------------------------------------------
// 设置合并（按 showKey 存取）
// ---------------------------------------------------------------------------

/**
 * 从「按 showKey 索引的设置表」中读取某部剧的设置。
 * 找不到时返回默认设置（全部关闭）。
 *
 * @param {Record<string, any>} table 形如 { 'show:123:1': {...} }
 * @param {string|null} showKey
 * @returns {{ introEnabled: boolean, introSeconds: number, outroEnabled: boolean, outroSeconds: number }}
 */
export function readShowSettings(table: SkipSettingsTable | null | undefined, showKey: string | null) {
  if (!table || typeof table !== 'object' || !showKey) return createDefaultSkipSettings();
  return normalizeSkipSettings(table[showKey]);
}

/**
 * 把某部剧的设置写回设置表（返回新对象，不修改入参）。
 * showKey 为空时原样返回（安全降级：无法确定剧集 → 不持久化）。
 *
 * @param {Record<string, any>} table
 * @param {string|null} showKey
 * @param {object} settings
 * @returns {Record<string, any>}
 */
export function writeShowSettings(table: SkipSettingsTable | null | undefined, showKey: string | null, settings: unknown) {
  const base = table && typeof table === 'object' ? { ...table } : {};
  if (!showKey) return base;
  base[showKey] = normalizeSkipSettings(settings);
  return base;
}

/**
 * 规范化整张设置表（读取磁盘后调用），丢弃非法条目。
 *
 * @param {any} raw
 * @returns {Record<string, object>}
 */
export function normalizeSettingsTable(raw: unknown): SkipSettingsTable {
  if (!raw || typeof raw !== 'object') return {};
  const out: SkipSettingsTable = {};
  for (const key of Object.keys(raw)) {
    if (typeof key !== 'string' || !key.startsWith('show:')) continue;
    out[key] = normalizeSkipSettings((raw as Record<string, unknown>)[key]);
  }
  return out;
}

// ---------------------------------------------------------------------------
// 展示辅助
// ---------------------------------------------------------------------------

/**
 * 把秒数格式化为「X分Y秒」中文描述（用于设置项副标题）。
 *
 * @param {number} totalSeconds
 * @returns {string}
 */
export function formatSkipDuration(totalSeconds: unknown) {
  const { minutes, seconds } = splitDuration(totalSeconds);
  if (minutes <= 0 && seconds <= 0) return '未设置';
  if (minutes <= 0) return `${seconds}秒`;
  if (seconds <= 0) return `${minutes}分`;
  return `${minutes}分${seconds}秒`;
}

// --- END OF FILE src/hooks/browser/skipIntroOutroLogic.ts ---
