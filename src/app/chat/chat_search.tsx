import type { ChatSearchParams } from '../../types/navigation';
import type { LocalChatMessage } from '../../hooks/chat/useChatMessages';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Platform, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useLocalSearchParams, useRouter } from 'expo-router';

import { useAppTheme } from '../../context/ThemeContext';
import { useAuth } from '../../hooks/useAuth';
import { useOwnerKey } from '../../hooks/useOwnerKey';
import { haptic } from '../../constants/haptics';
import { searchAgoraMessages } from '../../services/agoraChat';
import ChatSubPageFrame from '../../components/chat/ChatSubPageFrame';
import { chatColors, chatType } from '../../components/chat/chatDesign';
import GlassSurface from '../../components/ui/GlassSurface';
import SemanticIcon from '../../components/ui/SemanticIcon';
import { SearchResultsSkeleton } from '../../components/ui/SkeletonPresets';
import { useSharedTypography } from '../../components/ui/sharedTypography';

interface SearchResultItem {
  id: string;
  text: string;
  timestamp: number;
}

function HighlightedText({
  text,
  keyword,
  baseColor,
  accentColor,
}: {
  text: string;
  keyword: string;
  baseColor: string;
  accentColor: string;
}) {
  const kw = keyword.trim();
  if (!kw) return <Text style={{ color: baseColor }}>{text}</Text>;
  const lower = text.toLowerCase();
  const kwLower = kw.toLowerCase();
  const parts: { str: string; match: boolean }[] = [];
  let cursor = 0;
  while (cursor < text.length) {
    const idx = lower.indexOf(kwLower, cursor);
    if (idx === -1) {
      parts.push({ str: text.slice(cursor), match: false });
      break;
    }
    if (idx > cursor) parts.push({ str: text.slice(cursor, idx), match: false });
    parts.push({ str: text.slice(idx, idx + kw.length), match: true });
    cursor = idx + kw.length;
  }
  return (
    <>
      {parts.map((p, i) => (
        <Text
          key={i}
          style={p.match ? { color: accentColor, fontWeight: '600' } : { color: baseColor }}
        >
          {p.str}
        </Text>
      ))}
    </>
  );
}

/**
 * 聊天记录搜索页（本地缓存瞬时出结果 + 在线远端补充检索）
 */
export default function ChatSearchScreen() {
  const { isDark } = useAppTheme();
  const palette = isDark ? chatColors.dark : chatColors.light;
  const font = useSharedTypography();
  const router = useRouter();
  const { user } = useAuth()!;
  const { ownerKey, isOwnerKeyCurrent } = useOwnerKey();
  const { targetId, targetName } = useLocalSearchParams<Partial<ChatSearchParams>>();

  const [keyword, setKeyword] = useState('');
  const [activeKeyword, setActiveKeyword] = useState('');
  const [results, setResults] = useState<SearchResultItem[]>([]);
  const [searching, setSearching] = useState(false);
  const [searched, setSearched] = useState(false);
  const searchSeqRef = useRef(0);
  const prevSearchScopeRef = useRef(`${ownerKey}::${targetId ?? ''}`);

  useEffect(() => {
    const nextScope = `${ownerKey}::${targetId ?? ''}`;
    if (prevSearchScopeRef.current === nextScope) return;
    prevSearchScopeRef.current = nextScope;
    searchSeqRef.current += 1;
    queueMicrotask(() => {
      setKeyword('');
      setActiveKeyword('');
      setResults([]);
      setSearched(false);
      setSearching(false);
    });
  }, [ownerKey, targetId]);

  const currentUserId = user?.id ?? null;
  const handleSearch = useCallback(async () => {
    const kw = keyword.trim();
    if (!kw || !currentUserId || !targetId) {
      searchSeqRef.current += 1;
      setResults([]);
      setSearched(false);
      setActiveKeyword('');
      setSearching(false);
      return;
    }
    const seq = ++searchSeqRef.current;
    const ownerSnap = ownerKey;
    setActiveKeyword(kw);
    setSearching(true);
    setSearched(true);
    const kwLower = kw.toLowerCase();
    const map = new Map<string, SearchResultItem>();

    try {
      // ① 优先读取本地缓存（离线与弱网也能 0 延迟瞬时出结果）
      const [cachedRaw, deletedRaw] = await Promise.all([
        AsyncStorage.getItem(`@chatMessages_${currentUserId}_${targetId}`).catch(() => null),
        AsyncStorage.getItem(`@deletedMsgIds_${currentUserId}_${targetId}`).catch(() => null),
      ]);
      if (seq !== searchSeqRef.current || !isOwnerKeyCurrent(ownerSnap)) return;

      let deletedArr: string[] = [];
      if (deletedRaw) {
        try {
          const parsedDel = JSON.parse(deletedRaw);
          if (Array.isArray(parsedDel)) deletedArr = parsedDel as string[];
        } catch {}
      }
      const deletedSet = new Set<string>(deletedArr);
      if (cachedRaw) {
        try {
          const cached = JSON.parse(cachedRaw) as LocalChatMessage[];
          if (Array.isArray(cached)) {
            for (const m of cached) {
              if (!m?.id || deletedSet.has(m.id) || m.type === 'action') continue;
              if (typeof m.text === 'string' && m.text.toLowerCase().includes(kwLower)) {
                map.set(m.id, { id: m.id, text: m.text, timestamp: m.timestamp || Date.now() });
              }
            }
          }
        } catch {}
      }

      if (map.size > 0) {
        setResults(
          Array.from(map.values())
            .sort((a, b) => b.timestamp - a.timestamp)
            .slice(0, 50),
        );
      }

      // ② 并行补充远端/Agora 历史索引（离线时 searchAgoraMessages 会立即返回空数组，永不挂起）
      const agoraHits = await searchAgoraMessages(currentUserId, targetId, kw).catch(() => []);
      if (seq !== searchSeqRef.current || !isOwnerKeyCurrent(ownerSnap)) return;

      for (const m of agoraHits) {
        if (!m?.id || deletedSet.has(m.id) || m.type === 'action') continue;
        if (m.text && m.text.toLowerCase().includes(kwLower)) {
          map.set(m.id, { id: m.id, text: m.text, timestamp: m.timestamp || Date.now() });
        }
      }

      const sorted = Array.from(map.values())
        .sort((a, b) => b.timestamp - a.timestamp)
        .slice(0, 50);
      setResults(sorted);
    } catch {
      if (seq === searchSeqRef.current && isOwnerKeyCurrent(ownerSnap) && map.size === 0) setResults([]);
    } finally {
      if (seq === searchSeqRef.current && isOwnerKeyCurrent(ownerSnap)) setSearching(false);
    }
  }, [keyword, currentUserId, targetId, ownerKey, isOwnerKeyCurrent]);

  const handleOpenChat = useCallback(
    (msgId?: string) => {
      if (!targetId) return;
      haptic.light();
      router.push({
        pathname: '/chat_room',
        params: {
          targetId,
          targetName: targetName || '好友',
          ...(msgId ? { jumpMsgId: msgId } : {}),
        },
      });
    },
    [router, targetId, targetName],
  );

  return (
    <ChatSubPageFrame dark={isDark} title="查找聊天记录">
      {targetName ? (
        <Text style={[chatType.rowSubtitle, font('400'), styles.subtitle, { color: palette.secondaryText }]}>
          与「{targetName}」的聊天
        </Text>
      ) : null}

      <GlassSurface dark={isDark} radius={22} style={styles.searchPill}>
        <SemanticIcon name="search" size={18} color={palette.mutedText} />
        <TextInput
          style={[styles.input, font('400'), { color: palette.primaryText }]}
          placeholder="搜索聊天内容"
          placeholderTextColor={palette.mutedText}
          value={keyword}
          onChangeText={(val) => {
            setKeyword(val);
            if (!val.trim()) {
              searchSeqRef.current += 1;
              setResults([]);
              setSearched(false);
              setActiveKeyword('');
              setSearching(false);
            }
          }}
          onSubmitEditing={handleSearch}
          returnKeyType="search"
          autoFocus
        />
        {searching ? <ActivityIndicator size="small" color={palette.secondaryText} /> : null}
      </GlassSurface>

      <Text style={[chatType.sectionTitle, font('700'), styles.sectionHeading, { color: palette.primaryText }]}>
        结果
      </Text>

      <View style={[styles.card, { backgroundColor: palette.cardBg }]}>
        {searching && results.length === 0 ? (
          <SearchResultsSkeleton
            count={4}
            dividerColor={palette.rowSeparator}
            dark={isDark}
          />
        ) : searched && results.length === 0 ? (
          <Text style={[chatType.rowSubtitle, font('400'), styles.emptyText, { color: palette.secondaryText }]}>
            没有找到相关记录
          </Text>
        ) : !searched ? (
          <Text style={[chatType.rowSubtitle, font('400'), styles.emptyText, { color: palette.secondaryText }]}>
            输入关键词后按回车开始搜索
          </Text>
        ) : (
          results.map((m, index) => (
            <Pressable
              key={m.id}
              onPress={() => handleOpenChat(m.id)}
              accessibilityRole="button"
              accessibilityLabel={`查看消息：${m.text}`}
              style={({ pressed }) => [
                styles.resultRow,
                index > 0 && {
                  borderTopWidth: StyleSheet.hairlineWidth,
                  borderTopColor: palette.rowSeparator,
                },
                pressed && Platform.OS === 'ios' && { opacity: 0.65 },
              ]}
            >
              <Text
                numberOfLines={2}
                style={[chatType.rowTitle, font('400'), { color: palette.primaryText }]}
              >
                <HighlightedText
                  text={m.text || '[非文本消息]'}
                  keyword={activeKeyword}
                  baseColor={palette.primaryText}
                  accentColor={palette.accent}
                />
              </Text>
              <Text style={[chatType.timestamp, font('400'), styles.resultTime, { color: palette.mutedText }]}>
                {new Date(m.timestamp).toLocaleString('zh-CN')}
              </Text>
            </Pressable>
          ))
        )}
      </View>
    </ChatSubPageFrame>
  );
}

const styles = StyleSheet.create({
  subtitle: { marginTop: -8, marginBottom: 14 },
  searchPill: {
    height: 46,
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 16,
    gap: 10,
  },
  input: { flex: 1, fontSize: 16, height: '100%' },
  sectionHeading: { marginTop: 22, marginBottom: 10 },
  card: {
    borderRadius: 18,
    paddingHorizontal: 16,
  },
  emptyText: {
    paddingVertical: 20,
    textAlign: 'center',
  },
  resultRow: {
    paddingVertical: 14,
  },
  resultTime: {
    marginTop: 5,
  },
});
