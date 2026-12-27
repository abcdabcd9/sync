import type { MomentsParams } from '../../types/navigation';
import type { MomentsRow } from '../../types/database';
import React, { useCallback, useEffect, useState } from 'react';
import { Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';

import { useAppTheme } from '../../context/ThemeContext';
import { supabase } from '../../services/supabase';
import { haptic } from '../../constants/haptics';
import ChatSubPageFrame from '../../components/chat/ChatSubPageFrame';
import { chatColors, chatType } from '../../components/chat/chatDesign';
import SemanticIcon from '../../components/ui/SemanticIcon';
import { SkeletonCrossfade } from '../../components/ui/Skeleton';
import { MomentsFeedSkeleton } from '../../components/ui/SkeletonPresets';
import { useSharedTypography } from '../../components/ui/sharedTypography';

// params: id, nickname
// 好友动态（L3 独立页）：读取该好友公开发布的动态
//
// 数据来源：moments 表（阶段 6 规划表）。若表尚未创建，查询会失败，
// 此时降级为「暂无动态」空态，不报错、不阻塞页面。
const formatTime = (iso: string | null) => {
  if (!iso) return '';
  const d = new Date(iso);
  const now = Date.now();
  const diff = now - d.getTime();
  if (diff < 60 * 1000) return '刚刚';
  if (diff < 60 * 60 * 1000) return `${Math.floor(diff / 60000)} 分钟前`;
  if (diff < 24 * 60 * 60 * 1000) return `${Math.floor(diff / 3600000)} 小时前`;
  if (diff < 7 * 24 * 60 * 60 * 1000) return `${Math.floor(diff / 86400000)} 天前`;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

export default function FriendMomentsScreen() {
  const { isDark } = useAppTheme();
  const palette = isDark ? chatColors.dark : chatColors.light;
  const font = useSharedTypography();
  const router = useRouter();
  const { id, nickname } = useLocalSearchParams<Partial<MomentsParams>>();

  const [items, setItems] = useState<
    Pick<MomentsRow, 'id' | 'content' | 'images' | 'created_at' | 'visibility'>[]
  >([]);
  const [loading, setLoading] = useState(Boolean(id));
  const [unavailable, setUnavailable] = useState(false);

  const loadMoments = useCallback(
    async (isCancelled?: () => boolean) => {
      if (!id) return;
      try {
        // 只读该好友本人的动态，且仅公开可见（visibility = 'all' | 'friends'）
        const { data, error } = await supabase!
          .from('moments')
          .select('id, content, images, created_at, visibility')
          .eq('author_id', id)
          .in('visibility', ['all', 'friends'])
          .order('created_at', { ascending: false })
          .limit(50);
        if (isCancelled?.()) return;
        if (error) throw error;
        setItems(data || []);
        setUnavailable(false);
      } catch {
        if (isCancelled?.()) return;
        setItems([]);
        setUnavailable(true);
      } finally {
        if (!isCancelled?.()) setLoading(false);
      }
    },
    [id],
  );

  useEffect(() => {
    if (!id) return undefined;
    let cancelled = false;
    (async () => {
      await loadMoments(() => cancelled);
    })();
    return () => {
      cancelled = true;
    };
  }, [id, loadMoments]);

  // 朋友圈实时刷新：该好友发布 / 删除 / 修改动态时，本页立刻更新
  useEffect(() => {
    if (!id) return undefined;

    const channelName = `moments_realtime_${id}_${Date.now()}`;

    supabase!
      .getChannels()
      .filter((ch) => ch.topic === `realtime:${channelName}`)
      .forEach((ch) => supabase!.removeChannel(ch));

    let debounceTimer: ReturnType<typeof setTimeout> | null = null;
    const scheduleReload = () => {
      if (debounceTimer) clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => {
        debounceTimer = null;
        loadMoments();
      }, 400);
    };

    const channel = supabase!
      .channel(channelName)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'moments', filter: `author_id=eq.${id}` },
        scheduleReload,
      )
      .subscribe();

    return () => {
      if (debounceTimer) clearTimeout(debounceTimer);
      supabase!.removeChannel(channel);
    };
  }, [id, loadMoments]);

  const handleBack = () => {
    haptic.light();
    if (router.canGoBack()) router.back();
    else router.replace('/chat/contacts');
  };

  const displayName = nickname || '好友';

  return (
    <ChatSubPageFrame dark={isDark} title={`${displayName} 的动态`} onBack={handleBack}>
      <Text style={[chatType.sectionTitle, font('700'), styles.sectionHeading, { color: palette.primaryText }]}>
        {items.length > 0 ? `共 ${items.length} 条动态` : '动态'}
      </Text>

      <View style={[styles.groupCard, { backgroundColor: palette.cardBg }]}>
        <SkeletonCrossfade
          loading={loading}
          delayMs={90}
          fadeMs={180}
          skeleton={
            <MomentsFeedSkeleton
              count={3}
              dividerColor={palette.rowSeparator}
              dark={isDark}
            />
          }
        >
        {items.length === 0 ? (
          <View style={styles.empty}>
            <SemanticIcon name="photo" size={34} color={palette.mutedText} />
            <Text style={[chatType.rowTitle, font('500'), styles.emptyText, { color: palette.primaryText }]}>
              {unavailable ? '暂无可见动态' : 'TA 还没有发布动态'}
            </Text>
            <Text style={[chatType.rowSubtitle, font('400'), styles.emptyHint, { color: palette.secondaryText }]}>
              仅展示对方设置为「公开」或「仅好友」的动态
            </Text>
          </View>
        ) : (
          items.map((m, index) => {
            const images = Array.isArray(m.images) ? m.images : [];
            const isLast = index === items.length - 1;
            return (
              <View
                key={m.id}
                style={[
                  styles.card,
                  !isLast && { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: palette.rowSeparator },
                ]}
              >
                <Text style={[chatType.bubble, font('400'), { color: palette.primaryText }]}>
                  {m.content || '（无文字内容）'}
                </Text>
                {images.length > 0 && (
                  <View style={styles.imageRow}>
                    {images.slice(0, 3).map((_, i) => (
                      <View
                        key={`${m.id}_${i}`}
                        style={[styles.imageBox, { backgroundColor: palette.pageBg }]}
                      >
                        <SemanticIcon name="photo" size={18} color={palette.secondaryText} />
                      </View>
                    ))}
                    {images.length > 3 && (
                      <Text style={[chatType.rowSubtitle, font('500'), { color: palette.secondaryText }]}>
                        +{images.length - 3}
                      </Text>
                    )}
                  </View>
                )}
                <Text style={[chatType.timestamp, font('400'), styles.time, { color: palette.mutedText }]}>
                  {formatTime(m.created_at)}
                </Text>
              </View>
            );
          })
        )}
        </SkeletonCrossfade>
      </View>

      <Pressable
        onPress={handleBack}
        accessibilityRole="button"
        accessibilityLabel="返回联系人资料"
        style={({ pressed }) => [styles.footerBtn, pressed && styles.pressed]}
      >
        <Text style={[chatType.actionPill, font('500'), { color: palette.accent }]}>
          返回联系人资料
        </Text>
      </Pressable>
    </ChatSubPageFrame>
  );
}

const styles = StyleSheet.create({
  sectionHeading: {
    marginTop: 4,
    marginBottom: 10,
  },
  groupCard: {
    borderRadius: 18,
    paddingHorizontal: 16,
  },
  center: {
    paddingVertical: 44,
    alignItems: 'center',
  },
  empty: {
    alignItems: 'center',
    paddingVertical: 48,
    paddingHorizontal: 16,
  },
  emptyText: {
    marginTop: 12,
  },
  emptyHint: {
    marginTop: 6,
    textAlign: 'center',
    lineHeight: 19,
  },
  card: {
    paddingVertical: 14,
  },
  imageRow: {
    flexDirection: 'row',
    gap: 8,
    marginTop: 10,
    alignItems: 'center',
  },
  imageBox: {
    width: 64,
    height: 64,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  time: {
    marginTop: 10,
  },
  footerBtn: {
    alignItems: 'center',
    paddingVertical: 20,
  },
  pressed: Platform.OS === 'ios' ? { opacity: 0.68 } : {},
});
