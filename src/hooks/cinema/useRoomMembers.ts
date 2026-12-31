import { useMemo } from 'react';
import { useQuery } from 'convex/react';
import { api } from '../../../convex/_generated/api';
import type { CinemaRoomMember } from '../../components/cinema/CinemaOrdinaryPlayer';

export interface UseRoomMembersInput {
  roomId: string | null;
  selfUserId: string | null;
  selfName: string;
  selfAvatarUrl: string | null;
  partnerJoined: boolean;
  isOwnerMismatch: boolean;
}

/**
 * 🧑‍🤝‍🧑 放映厅真实成员身份与头像解析（Convex `cinema.getRoomSnapshot` 实时订阅）
 * 成员名称与头像由 Convex 服务端按真实 `users` 档案解析，客户端无需重复建立额外 presence 通道。
 */
export function useRoomMembers({
  roomId,
  selfUserId,
  selfName,
  selfAvatarUrl,
  partnerJoined,
  isOwnerMismatch,
}: UseRoomMembersInput): CinemaRoomMember[] {
  const snapshot = useQuery(
    api.cinema.getRoomSnapshot,
    !isOwnerMismatch && roomId && selfUserId ? { roomId } : 'skip',
  );

  return useMemo(() => {
    if (isOwnerMismatch || !selfUserId) return [];

    const selfMember: CinemaRoomMember = {
      id: selfUserId,
      name: selfName.trim() || '我',
      avatarUrl: selfAvatarUrl,
      isSelf: true,
    };

    const seenRemoteIds = new Set<string>();
    const remoteMembers: CinemaRoomMember[] = [];
    for (const m of snapshot?.members ?? []) {
      if (m.isSelf || m.id === selfUserId || seenRemoteIds.has(m.id)) continue;
      seenRemoteIds.add(m.id);
      remoteMembers.push({
        id: m.id,
        name: m.name || '房间成员',
        avatarUrl: m.avatarUrl ?? null,
        isSelf: false,
      });
    }

    if (remoteMembers.length > 0) {
      return [selfMember, ...remoteMembers];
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
    snapshot?.members,
    partnerJoined,
  ]);
}
