// --- START OF FILE src/hooks/chat/useFriendActions.ts ---
import { useCallback } from 'react';
import { api } from '../../../convex/_generated/api';
import type { Id } from '../../../convex/_generated/dataModel';
import { convexClient } from '../../services/convex';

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

      try {
        await convexClient.mutation(api.friends.removeFriend, {
          friendId: friendId as Id<'users'>,
        });
        return { ok: true };
      } catch (e) {
        return { ok: false, error: errMessage(e, '删除失败') };
      }
    },
    [user]
  );

  /**
   * 更新好友备注（仅更新「我 → 对方」的个人视角元信息）
   */
  const updateRemark = useCallback(
    async (friendId: string, remark: string | null | undefined): Promise<FriendActionResult> => {
      if (!user?.id) return { ok: false, error: '未登录' };
      if (!friendId) return { ok: false, error: '缺少好友 ID' };
      if (friendId === user.id) return { ok: false, error: '不能给自己设备注' };
      if (!convexClient) return { ok: false, error: '服务未连接' };

      try {
        await convexClient.mutation(api.friends.updateFriendMeta, {
          friendId: friendId as Id<'users'>,
          remark: remark ? remark.trim() : '',
        });
        return { ok: true };
      } catch (e) {
        return { ok: false, error: errMessage(e, '更新失败') };
      }
    },
    [user]
  );

  return { deleteFriend, updateRemark };
}
// --- END OF FILE src/hooks/chat/useFriendActions.ts ---
