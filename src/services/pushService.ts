// --- START OF FILE src/services/pushService.ts ---
import { api } from '../../convex/_generated/api';
import type { Id } from '../../convex/_generated/dataModel';
import { convexClient } from './convex';
import type { PushSendResult } from '../types/result';

/**
 * 服务端受控推送代理（Convex Action `api.push.sendPush`）：
 * - iOS（全球含国内）：经 APNs 直达
 * - 海外安卓：经保留的 FCM 通道直达
 * - 国内安卓前台/后台存活时：额外由 Agora Chat 长连接触发本地系统弹窗（零谷歌依赖）
 */
export async function sendPushNotification(
  receiverId: string,
  title: string,
  body: string,
  data: Record<string, unknown> = {},
): Promise<PushSendResult> {
  if (!receiverId) {
    return { ok: false, reason: 'missing receiverId' };
  }
  if (!convexClient) {
    return { ok: false, reason: 'convex not configured' };
  }

  try {
    const res = await convexClient.action(api.push.sendPush, {
      targetUserId: receiverId as Id<'users'>,
      title: title || undefined,
      body,
      data,
    });
    if (!res?.ok) {
      return { ok: false, reason: res?.reason || 'push failed' };
    }
    return { ok: true } as PushSendResult;
  } catch (error) {
    const msg = (error as { message?: string } | null)?.message ?? String(error);
    console.warn('⚠️ 发送推送异常:', msg);
    return { ok: false, reason: msg };
  }
}
// --- END OF FILE src/services/pushService.ts ---
