import type { ChatSearchParams } from '../../types/navigation';
import type { LocalChatMessage } from '../../hooks/chat/useChatMessages';
import React, { useCallback, useState } from 'react';
import { ActivityIndicator, StyleSheet, Text, TextInput, View } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useLocalSearchParams } from 'expo-router';

import { useAppTheme } from '../../context/ThemeContext';
import { useAuth } from '../../hooks/useAuth';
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

/**
 * 聊天记录搜索页（Agora Chat 本地数据库检索 + 本地会话缓存兜底）
 */
export default function ChatSearchScreen() {
  const { isDark } = useAppTheme();
  const palette = isDark ? chatColors.dark : chatColors.light;
  const font = useSharedTypography();
  const { user } = useAuth()!;
  const { targetId, targetName } = useLocalSearchParams<Partial<ChatSearchParams>>();

  const [keyword, setKeyword] = useState('');
  const [results, setResults] = useState<SearchResultItem[]>([]);
  const [searching, setSearching] = useState(false);
  const [searched, setSearched] = useState(false);

  const currentUserId = user?.id ?? null;
  const handleSearch = useCallback(async () => {
    const kw = keyword.trim();
    if (!kw || !currentUserId || !targetId) return;
    setSearching(true);
    setSearched(true);
    try {
      const kwLower = kw.toLowerCase();
      const [agoraHits, cachedRaw, deletedRaw] = await Promise.all([
        searchAgoraMessages(currentUserId, targetId, kw),
        AsyncStorage.getItem(`@chatMessages_${currentUserId}_${targetId}`).catch(() => null),
        AsyncStorage.getItem(`@deletedMsgIds_${currentUserId}_${targetId}`).catch(() => null),
      ]);

      const deletedSet = new Set<string>(deletedRaw ? (JSON.parse(deletedRaw) as string[]) : []);
      const map = new Map<string, SearchResultItem>();

      for (const m of agoraHits) {
        if (deletedSet.has(m.id)) continue;
        if (m.text && m.text.toLowerCase().includes(kwLower)) {
          map.set(m.id, { id: m.id, text: m.text, timestamp: m.timestamp || Date.now() });
        }
      }

      if (cachedRaw) {
        try {
          const cached = JSON.parse(cachedRaw) as LocalChatMessage[];
          if (Array.isArray(cached)) {
            for (const m of cached) {
              if (!m?.id || deletedSet.has(m.id) || map.has(m.id)) continue;
              if (typeof m.text === 'string' && m.text.toLowerCase().includes(kwLower)) {
                map.set(m.id, { id: m.id, text: m.text, timestamp: m.timestamp || Date.now() });
              }
            }
          }
        } catch {}
      }

      const sorted = Array.from(map.values())
        .sort((a, b) => b.timestamp - a.timestamp)
        .slice(0, 50);
      setResults(sorted);
    } catch {
      setResults([]);
    } finally {
      setSearching(false);
    }
  }, [keyword, currentUserId, targetId]);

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
          onChangeText={setKeyword}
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
        {searching ? (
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
            <View
              key={m.id}
              style={[
                styles.resultRow,
                index > 0 && {
                  borderTopWidth: StyleSheet.hairlineWidth,
                  borderTopColor: palette.rowSeparator,
                },
              ]}
            >
              <Text
                numberOfLines={2}
                style={[chatType.rowTitle, font('400'), { color: palette.primaryText }]}
              >
                {m.text || '[非文本消息]'}
              </Text>
              <Text style={[chatType.timestamp, font('400'), styles.resultTime, { color: palette.mutedText }]}>
                {new Date(m.timestamp).toLocaleString('zh-CN')}
              </Text>
            </View>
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
