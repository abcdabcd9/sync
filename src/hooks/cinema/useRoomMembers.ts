import { useEffect, useMemo, useRef, useState } from 'react';
import type { CinemaRoomMember } from '../../components/cinema/CinemaOrdinaryPlayer';
import { supabase } from '../../services/supabase';
import type { ProfilesRow } from '../../types/database';
import { useOwnerKey } from '../useOwnerKey';

const MEMBER_RECONNECT_BASE_MS = 1500;
const MEMBER_RECONNECT_MAX_MS = 15000;
const MEMBER_RECONNECT_MAX_ATTEMPTS = 5;

type MemberProfileRow = Pick<ProfilesRow, 'id' | 'nickname' | 'username' | 'avatar_url'>;

export interface UseRoomMembersInput {
  roomId: string | null;
  selfUserId: string | null;
  selfName: string;
  selfAvatarUrl: string | null;
  partnerJoined: boolean;
  isOwnerMismatch: boolean;
}

/**
 * 🧑‍🤝‍🧑 R3-05：放映厅真实成员身份与头像解析（独立 presence 通道 + 受 RLS 保护的 profiles 查询）。
 *
 * 安全与兼容边界：
 * - 不修改 useSyncRoom / useCinema 的既有信令与返回形状（零破坏 P1.4 R4/R5 等价基线）；
 * - presence 仅广播已认证的 `userId`，绝不信任远端广播的昵称或头像 URL；
 * - 收到远端 `userId` 后由客户端经 Supabase `profiles` 表查验真实昵称与头像（受 RLS 约束）；
 * - 若对端为旧版本客户端未加入成员通道、或 profiles 不可读，则平滑降级为中性占位「房间成员」；
 * - 切号（ownerKey 变化）瞬间立即清空旧账号的成员缓存，防止跨账号泄露。
 */
export function useRoomMembers({
  roomId,
  selfUserId,
  selfName,
  selfAvatarUrl,
  partnerJoined,
  isOwnerMismatch,
}: UseRoomMembersInput): CinemaRoomMember[] {
  const { ownerKey, isOwnerKeyCurrent } = useOwnerKey();
  const [remoteState, setRemoteState] = useState<{
    ownerKey: string;
    roomId: string | null;
    members: CinemaRoomMember[];
  }>({ ownerKey, roomId, members: [] });
  const [reconnectTick, setReconnectTick] = useState(0);
  const reconnectAttemptsRef = useRef(0);
  const reconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const prevScopeRef = useRef<string>('');

  useEffect(() => {
    const scopeKey = `${ownerKey}::${roomId ?? ''}::${selfUserId ?? ''}`;
    if (prevScopeRef.current !== scopeKey) {
      prevScopeRef.current = scopeKey;
      reconnectAttemptsRef.current = 0;
      if (reconnectTimerRef.current) {
        clearTimeout(reconnectTimerRef.current);
        reconnectTimerRef.current = null;
      }
    }
    if (isOwnerMismatch || !roomId || !selfUserId || !supabase) return;

    let active = true;
    const ownerSnapshot = ownerKey;
    const roomSnapshot = roomId;
    const isCurrent = () => active && isOwnerKeyCurrent(ownerSnapshot);

    const channel = supabase.channel(`cinema_members:${roomSnapshot}`, {
      config: { presence: { key: selfUserId } },
    });

    const syncProfiles = async () => {
      if (!isCurrent() || !supabase) return;
      const presence = channel.presenceState<Record<string, unknown>>();
      const remoteIds = new Set<string>();

      for (const [presenceKey, entries] of Object.entries(presence)) {
        if (presenceKey && presenceKey !== selfUserId) {
          remoteIds.add(presenceKey);
        }
        if (Array.isArray(entries)) {
          for (const entry of entries) {
            const uid = typeof entry?.userId === 'string' ? entry.userId.trim() : '';
            if (uid && uid !== selfUserId) remoteIds.add(uid);
          }
        }
      }

      const ids = [...remoteIds];
      if (ids.length === 0) {
        if (isCurrent()) {
          setRemoteState({ ownerKey: ownerSnapshot, roomId: roomSnapshot, members: [] });
        }
        return;
      }

      try {
        const { data } = await supabase
          .from('profiles')
          .select('id, nickname, username, avatar_url')
          .in('id', ids);

        if (!isCurrent()) return;

        const profileMap = new Map<string, MemberProfileRow>();
        for (const row of (data || []) as MemberProfileRow[]) {
          profileMap.set(row.id, row);
        }

        const resolved: CinemaRoomMember[] = ids.map((id) => {
          const row = profileMap.get(id);
          const displayName = row?.nickname?.trim() || row?.username?.trim() || '房间成员';
          return {
            id,
            name: displayName,
            avatarUrl: row?.avatar_url ?? null,
            isSelf: false,
          };
        });

        setRemoteState({ ownerKey: ownerSnapshot, roomId: roomSnapshot, members: resolved });
      } catch {
        if (isCurrent()) {
          setRemoteState({ ownerKey: ownerSnapshot, roomId: roomSnapshot, members: [] });
        }
      }
    };

    channel.on('presence', { event: 'sync' }, () => {
      void syncProfiles();
    });

    channel.subscribe((status: string) => {
      if (!isCurrent()) return;
      if (status === 'SUBSCRIBED') {
        reconnectAttemptsRef.current = 0;
        if (reconnectTimerRef.current) {
          clearTimeout(reconnectTimerRef.current);
          reconnectTimerRef.current = null;
        }
        void channel.track({ userId: selfUserId });
      } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
        const attempt = reconnectAttemptsRef.current;
        if (attempt < MEMBER_RECONNECT_MAX_ATTEMPTS) {
          reconnectAttemptsRef.current = attempt + 1;
          const delay = Math.min(MEMBER_RECONNECT_BASE_MS * Math.pow(2, attempt), MEMBER_RECONNECT_MAX_MS);
          if (reconnectTimerRef.current) clearTimeout(reconnectTimerRef.current);
          reconnectTimerRef.current = setTimeout(() => {
            if (!isCurrent()) return;
            setReconnectTick((n) => n + 1);
          }, delay);
        }
      }
    });

    return () => {
      active = false;
      if (reconnectTimerRef.current) {
        clearTimeout(reconnectTimerRef.current);
        reconnectTimerRef.current = null;
      }
      supabase?.removeChannel(channel);
    };
  }, [roomId, selfUserId, ownerKey, isOwnerKeyCurrent, isOwnerMismatch, reconnectTick]);

  return useMemo(() => {
    if (isOwnerMismatch || !selfUserId) return [];

    const selfMember: CinemaRoomMember = {
      id: selfUserId,
      name: selfName.trim() || '我',
      avatarUrl: selfAvatarUrl,
      isSelf: true,
    };

    const validRemote =
      remoteState.ownerKey === ownerKey && remoteState.roomId === roomId
        ? remoteState.members
        : [];

    if (validRemote.length > 0) {
      return [selfMember, ...validRemote];
    }

    if (partnerJoined) {
      return [
        selfMember,
        { id: 'remote', name: '房间成员', avatarUrl: null, isSelf: false },
      ];
    }

    return [selfMember];
  }, [
    isOwnerMismatch,
    selfUserId,
    selfName,
    selfAvatarUrl,
    remoteState,
    ownerKey,
    roomId,
    partnerJoined,
  ]);
}
