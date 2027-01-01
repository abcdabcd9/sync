import React, { useEffect, useRef, useState, type ComponentRef } from 'react';
import {
  Modal,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
  type TextInputSelectionChangeEvent,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import * as Haptics from 'expo-haptics';
import { useAppTheme } from '../../context/ThemeContext';
import GlassSurface from '../ui/GlassSurface';
import SemanticIcon from '../ui/SemanticIcon';
import { chatColors } from './chatDesign';
import type { ChatActionMessage } from '../ChatContextMenu';

interface ChatTextSelectModalProps {
  message: ChatActionMessage | null;
  onClose: () => void;
  onCopyText: (selectedText: string) => void;
  onQuoteText: (msg: ChatActionMessage, selectedText: string) => void;
}

/**
 * 微信式自由选词浮层（原生选择浮标）：
 * - Android：`editable={true}` + `showSoftInputOnFocus={false}` + 只读受控 `value`，
 *   保留系统原生蓝色水滴浮标与长按拖选，同时绝不弹出软键盘；
 * - iOS：`editable={false}` 的原生 `UITextView`，直接支持双端原生选词浮标；
 * - 实时追踪选区，支持对选中片段（或全文）一键「复制」或「引用」。
 */
export default function ChatTextSelectModal({
  message,
  onClose,
  onCopyText,
  onQuoteText,
}: ChatTextSelectModalProps) {
  const { isDark } = useAppTheme();
  const chatTheme = isDark ? chatColors.dark : chatColors.light;
  const insets = useSafeAreaInsets();

  const fullText = message?.text ?? '';
  const inputRef = useRef<ComponentRef<typeof TextInput> | null>(null);
  const [selection, setSelection] = useState<{ start: number; end: number }>({
    start: 0,
    end: 0,
  });

  useEffect(() => {
    if (!message || !fullText) return;
    queueMicrotask(() => setSelection({ start: 0, end: fullText.length }));
    // Android 上打开后自动聚焦并全选文字（不弹键盘），立即呼出两端原生浮标方便拖动微调
    if (Platform.OS === 'android') {
      const timer = setTimeout(() => {
        try {
          inputRef.current?.focus();
          inputRef.current?.setSelection(0, fullText.length);
        } catch {}
      }, 90);
      return () => clearTimeout(timer);
    }
    return undefined;
  }, [message, fullText]);

  if (!message || !fullText) return null;

  const selStart = Math.max(0, Math.min(selection.start, selection.end));
  const selEnd = Math.min(fullText.length, Math.max(selection.start, selection.end));
  const hasPartialSelection = selEnd > selStart && selEnd - selStart < fullText.length;
  const selectedSnippet =
    selEnd > selStart ? fullText.slice(selStart, selEnd).trim() : fullText.trim();
  const activeCount = selEnd > selStart ? selEnd - selStart : fullText.length;

  const handleSelectionChange = (e: TextInputSelectionChangeEvent) => {
    const next = e.nativeEvent.selection;
    setSelection({ start: next.start, end: next.end });
  };

  const handleSelectAll = () => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    setSelection({ start: 0, end: fullText.length });
    try {
      if (Platform.OS === 'android') {
        inputRef.current?.focus();
      }
      inputRef.current?.setSelection(0, fullText.length);
    } catch {}
  };

  const handleCopy = () => {
    const target = selectedSnippet || fullText;
    onClose();
    onCopyText(target);
  };

  const handleQuote = () => {
    const target = selectedSnippet || fullText;
    const snap = message;
    onClose();
    onQuoteText(snap, target);
  };

  const darkBorder = isDark
    ? { borderWidth: StyleSheet.hairlineWidth, borderColor: 'rgba(255,255,255,0.14)' }
    : { borderWidth: StyleSheet.hairlineWidth, borderColor: 'rgba(0,0,0,0.06)' };

  return (
    <Modal
      visible
      transparent
      animationType="fade"
      statusBarTranslucent
      onRequestClose={onClose}
    >
      <View style={[styles.root, { backgroundColor: chatTheme.pageBg }]}>
        {/* 顶部栏 */}
        <View style={[styles.topBar, { paddingTop: Math.max(insets.top + 10, 20) }]}>
          <View style={styles.hintCol}>
            <Text style={[styles.title, { color: chatTheme.primaryText }]}>选择文字</Text>
            <Text style={[styles.subtitle, { color: chatTheme.secondaryText }]}>
              {hasPartialSelection
                ? `已选 ${activeCount} 字，可直接复制或引用`
                : '长按或拖动浮标选择任意片段'}
            </Text>
          </View>
          <Pressable
            onPress={() => {
              Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
              onClose();
            }}
            accessibilityRole="button"
            accessibilityLabel="关闭选择文字"
            style={({ pressed }) => [pressed && styles.pressed]}
          >
            <GlassSurface dark={isDark} radius={20} style={[styles.closeBtn, darkBorder]}>
              <SemanticIcon name="close" size={18} color={chatTheme.primaryText} />
            </GlassSurface>
          </Pressable>
        </View>

        {/* 自由选词区（支持系统原生拖动浮标） */}
        <View style={styles.editorWrap}>
          <TextInput
            ref={inputRef}
            value={fullText}
            onChangeText={() => {}}
            multiline
            scrollEnabled
            editable={Platform.OS === 'android'}
            showSoftInputOnFocus={false}
            caretHidden={false}
            selectTextOnFocus={false}
            selectionColor={isDark ? 'rgba(64,156,255,0.36)' : 'rgba(0,122,255,0.22)'}
            cursorColor={chatTheme.accent}
            onSelectionChange={handleSelectionChange}
            textAlignVertical="top"
            style={[styles.selectableText, { color: chatTheme.primaryText }]}
          />
        </View>

        {/* 底部操作栏：全选 / 复制 / 引用 */}
        <View style={[styles.bottomBar, { paddingBottom: Math.max(insets.bottom + 14, 22) }]}>
          <GlassSurface dark={isDark} radius={24} style={[styles.actionDock, darkBorder]}>
            <Pressable
              onPress={handleSelectAll}
              accessibilityRole="button"
              accessibilityLabel="全选"
              style={({ pressed }) => [styles.dockBtn, pressed && styles.pressed]}
            >
              <SemanticIcon name="textCursor" size={17} color={chatTheme.primaryText} />
              <Text style={[styles.dockLabel, { color: chatTheme.primaryText }]}>全选</Text>
            </Pressable>

            <View style={[styles.dockSep, { backgroundColor: chatTheme.divider }]} />

            <Pressable
              onPress={handleCopy}
              accessibilityRole="button"
              accessibilityLabel="复制所选文字"
              style={({ pressed }) => [styles.dockBtn, pressed && styles.pressed]}
            >
              <SemanticIcon name="copy" size={17} color={chatTheme.primaryText} />
              <Text style={[styles.dockLabel, { color: chatTheme.primaryText }]}>
                {hasPartialSelection ? '复制选中' : '复制全文'}
              </Text>
            </Pressable>

            <View style={[styles.dockSep, { backgroundColor: chatTheme.divider }]} />

            <Pressable
              onPress={handleQuote}
              accessibilityRole="button"
              accessibilityLabel="引用所选文字"
              style={({ pressed }) => [styles.dockBtn, pressed && styles.pressed]}
            >
              <SemanticIcon name="chatBubbles" size={17} color={chatTheme.accent} />
              <Text style={[styles.dockLabel, styles.dockLabelAccent, { color: chatTheme.accent }]}>
                {hasPartialSelection ? '引用选中' : '引用全文'}
              </Text>
            </Pressable>
          </GlassSurface>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 20,
    paddingBottom: 12,
    gap: 12,
  },
  hintCol: {
    flex: 1,
    gap: 3,
  },
  title: {
    fontSize: 18,
    fontWeight: '700',
    lineHeight: 24,
  },
  subtitle: {
    fontSize: 13,
    lineHeight: 18,
  },
  closeBtn: {
    width: 40,
    height: 40,
    alignItems: 'center',
    justifyContent: 'center',
  },
  editorWrap: {
    flex: 1,
    paddingHorizontal: 24,
    paddingVertical: 16,
  },
  selectableText: {
    flex: 1,
    fontSize: 22,
    lineHeight: 34,
    padding: 0,
    includeFontPadding: false,
  },
  bottomBar: {
    paddingHorizontal: 20,
    paddingTop: 10,
  },
  actionDock: {
    flexDirection: 'row',
    alignItems: 'center',
    height: 52,
    paddingHorizontal: 6,
  },
  dockBtn: {
    flex: 1,
    height: '100%',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
  },
  dockSep: {
    width: StyleSheet.hairlineWidth,
    height: 22,
  },
  dockLabel: {
    fontSize: 15,
    fontWeight: '500',
  },
  dockLabelAccent: {
    fontWeight: '600',
  },
  pressed: Platform.OS === 'ios' ? { opacity: 0.65 } : { opacity: 0.78 },
});
