// --- START OF FILE src/hooks/chat/useFriendActions.ts ---
import { useCallback } from 'react';
import { api } from '../../../convex/_generated/api';
import type { Id } from '../../../convex/_generated/dataModel';
import { convexClient } from '../../services/convex';
import { enqueueOutboxOp } from '../../services/offlineOutbox';

export interface FriendActionsUser {
  id?: string | null;
}

export interface FriendActionResult {
  ok: boolean;
  error?: string;
  created?: boolean;
}

export interface FriendActionsApi {
  deleteFriend: (friendId: string) => Promise<FriendActionResult>;
  updateRemark: (friendId: string, remark: string | null | undefined) => Promise<FriendActionResult>;
}

const errMessage = (e: unknown, fallback: string): string => {
  const dataMsg = (e as { data?: { message?: string } } | null | undefined)?.data?.message;
  if (dataMsg) return dataMsg;
  const msg = (e as { message?: string } | null | undefined)?.message;
  return msg || fallback;
};

export function useFriendActions(user: FriendActionsUser | null | undefined): FriendActionsApi {
  /**
   * 删除好友（Convex 服务端原子双向解除，同时自动解除伴侣与撤销健康授权）
   */
  const deleteFriend = useCallback(
    async (friendId: string): Promise<FriendActionResult> => {
      if (!user?.id) return { ok: false, error: '未登录' };
      if (!friendId) return { ok: false, error: '缺少好友 ID' };
      if (friendId === user.id) return { ok: false, error: '不能删除自己' };
      if (!convexClient) return { ok: false, error: '服务未连接' };
      if (!convexClient.connectionState().isWebSocketConnected) {
        return { ok: false, error: '当前处于离线状态，删除好友需要联网确认' };
      }

      let timer: ReturnType<typeof setTimeout> | null = null;
      try {
        await Promise.race([
          convexClient.mutation(api.friends.removeFriend, {
            friendId: friendId as Id<'users'>,
          }),
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new Error('网络响应超时，请稍后重试')), 8000);
          }),
        ]);
        return { ok: true };
      } catch (e) {
        return { ok: false, error: errMessage(e, '删除失败') };
      } finally {
        if (timer) clearTimeout(timer);
      }
    },
    [user]
  );

  /**
   * 更新好友备注（离线优先：立即入队并触发本地覆盖层，联网后自动回放上云）
   */
  const updateRemark = useCallback(
    async (friendId: string, remark: string | null | undefined): Promise<FriendActionResult> => {
      if (!user?.id) return { ok: false, error: '未登录' };
      if (!friendId) return { ok: false, error: '缺少好友 ID' };
      if (friendId === user.id) return { ok: false, error: '不能给自己设备注' };

      enqueueOutboxOp(user.id, {
        kind: 'friend.updateMeta',
        payload: {
          friendId,
          remark: remark ? remark.trim() : '',
        },
      });
      return { ok: true };
    },
    [user]
  );

  return { deleteFriend, updateRemark };
}
// --- END OF FILE src/hooks/chat/useFriendActions.ts ---
