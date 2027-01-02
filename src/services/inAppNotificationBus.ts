export interface InAppNotificationPayload {
  id: string;
  type: 'chat' | 'friend_request' | 'cinema' | 'health' | 'call' | 'system';
  title: string;
  body: string;
  targetId?: string;
  targetName?: string;
  roomId?: string;
  /** 可选头像直链（副账号提醒直接复用，无需跨账号查表） */
  avatarUrl?: string | null;
  /** 可选消息唯一 ID（避免短时间连续发送相同短词如「好」被误去重） */
  messageId?: string;
  /** 接收该消息的本机账号 ID（多账号场景下用于标注与点击自动切号） */
  recipientId?: string;
  /** 接收该消息的本机账号显示名（用于弹窗显式标注） */
  recipientName?: string;
  createdAt: number;
}

export interface PendingNotificationNavTarget {
  recipientId?: string;
  type?: string;
  targetId?: string;
  targetName?: string;
  roomId?: string;
  createdAt: number;
}

let pendingNavTarget: PendingNotificationNavTarget | null = null;
const pendingNavListeners = new Set<() => void>();

/** 切号完成后原子投递的待跳转目标，彻底消除切号后 60ms 盲跳被根路由守卫覆盖的竞态 */
export function setPendingNotificationNav(target: Omit<PendingNotificationNavTarget, 'createdAt'> | null): void {
  pendingNavTarget = target ? { ...target, createdAt: Date.now() } : null;
  for (const fn of pendingNavListeners) {
    try {
      fn();
    } catch {}
  }
}

export function peekPendingNotificationNav(): PendingNotificationNavTarget | null {
  if (!pendingNavTarget) return null;
  // 超过 15 秒未消费的陈旧目标自动过期丢弃
  if (Date.now() - pendingNavTarget.createdAt > 15_000) {
    pendingNavTarget = null;
    return null;
  }
  return pendingNavTarget;
}

export function consumePendingNotificationNav(): PendingNotificationNavTarget | null {
  const cur = peekPendingNotificationNav();
  pendingNavTarget = null;
  return cur;
}

export function subscribePendingNotificationNav(listener: () => void): () => void {
  pendingNavListeners.add(listener);
  return () => {
    pendingNavListeners.delete(listener);
  };
}

export type InAppNotificationInput = Omit<InAppNotificationPayload, 'id' | 'createdAt'>;

type BannerListener = (event: { kind: 'show'; item: InAppNotificationPayload } | { kind: 'dismiss'; targetId?: string }) => void;

const listeners = new Set<BannerListener>();
const recentDedup = new Map<string, number>();
const DEDUP_WINDOW_MS = 3500;

function normalizeDedupBody(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed === '[语音消息]' || trimmed === '[语音]') return '[voice]';
  if (trimmed === '[邀请同步观影]' || trimmed.includes('邀请你一起看')) return '[cinema_invite]';
  if (trimmed.includes('成为你的健康搭子') || trimmed.includes('已成为健康搭子')) return '[partner_accepted]';
  return trimmed;
}

function isDuplicate(input: InAppNotificationInput): boolean {
  const now = Date.now();
  // 清理过期去重键
  for (const [k, ts] of recentDedup.entries()) {
    if (now - ts > DEDUP_WINDOW_MS) recentDedup.delete(k);
  }
  const normalizedBody = normalizeDedupBody(input.body || '');
  // 若带明确 messageId，仅对同一 messageId 或跨通道同文做精确去重，不误杀对方连发两条相同短词
  const key = input.messageId
    ? `msg:${input.recipientId ?? ''}:${input.messageId}`
    : `${input.recipientId ?? ''}:${input.targetId ?? ''}:${normalizedBody}`;
  const prev = recentDedup.get(key);
  if (prev !== undefined && now - prev <= DEDUP_WINDOW_MS) {
    return true;
  }
  recentDedup.set(key, now);
  return false;
}

/**
 * 在软件前台顶部弹出应用内 Liquid Glass 通知横幅（自动对 Agora 实时通道与远程推送做 3.5s 去重）
 */
export function showInAppNotification(input: InAppNotificationInput): void {
  if (!input.title && !input.body) return;
  if (isDuplicate(input)) return;

  const item: InAppNotificationPayload = {
    ...input,
    id: `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    createdAt: Date.now(),
  };
  for (const fn of listeners) {
    try {
      fn({ kind: 'show', item });
    } catch {}
  }
}

/**
 * 主动收起当前展示的应用内通知（传入 targetId 时仅收起对应会话的横幅）
 */
export function dismissInAppNotification(targetId?: string): void {
  for (const fn of listeners) {
    try {
      fn({ kind: 'dismiss', targetId });
    } catch {}
  }
}

export function subscribeInAppNotifications(listener: BannerListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
