import type { ChatSearchParams } from '../../types/navigation';
import type { MessagesRow } from '../../types/database';
import React, { useCallback, useState } from 'react';
import { ActivityIndicator, StyleSheet, Text, TextInput, View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';

import { useAppTheme } from '../../context/ThemeContext';
import { useAuth } from '../../hooks/useAuth';
import { supabase } from '../../services/supabase';
import ChatSubPageFrame from '../../components/chat/ChatSubPageFrame';
import { chatColors, chatType } from '../../components/chat/chatDesign';
import GlassSurface from '../../components/ui/GlassSurface';
import SemanticIcon from '../../components/ui/SemanticIcon';
import { SearchResultsSkeleton } from '../../components/ui/SkeletonPresets';
import { useSharedTypography } from '../../components/ui/sharedTypography';

/**
 * 聊天记录搜索页（Figma `308:1451` / `308:1507` / `320:1823`）：
 * 保留单边软删除 `deleted_by` 过滤与归属范围校验。
 */
export default function ChatSearchScreen() {
  const { isDark } = useAppTheme();
  const palette = isDark ? chatColors.dark : chatColors.light;
  const font = useSharedTypography();
  const { user } = useAuth()!;
  const { targetId, targetName } = useLocalSearchParams<Partial<ChatSearchParams>>();

  const [keyword, setKeyword] = useState('');
  const [results, setResults] = useState<
    Pick<MessagesRow, 'id' | 'text' | 'type' | 'created_at' | 'user_id'>[]
  >([]);
  const [searching, setSearching] = useState(false);
  const [searched, setSearched] = useState(false);

  const handleSearch = useCallback(async () => {
    const kw = keyword.trim();
    if (!kw || !user || !targetId) return;
    setSearching(true);
    setSearched(true);
    try {
      const { data } = await supabase!
        .from('messages')
        .select('id, text, type, created_at, user_id')
        .or(
          `and(user_id.eq.${user.id},receiver_id.eq.${targetId}),and(user_id.eq.${targetId},receiver_id.eq.${user.id})`,
        )
        .not('deleted_by', 'cs', `{${user.id}}`)
        .ilike('text', `%${kw}%`)
        .order('created_at', { ascending: false })
        .limit(50);
      setResults(data || []);
    } catch {
      setResults([]);
    } finally {
      setSearching(false);
    }
  }, [keyword, user, targetId]);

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
                {new Date(m.created_at!).toLocaleString('zh-CN')}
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
