import type { ComponentRef, RefObject } from 'react';
import { Animated, Pressable, StyleSheet, Text, View } from 'react-native';
import SemanticIcon from '../ui/SemanticIcon';
import { useSharedTypography } from '../ui/sharedTypography';
import BrowserFloatingPanel from './BrowserFloatingPanel';
import { browserChromeColors, browserChromeType } from './browserDesign';

interface BrowserMenuModalProps {
  visible: boolean;
  onRequestClose: () => void;
  isDark: boolean;
  menuAnim?: Animated.Value;
  blurTarget?: RefObject<ComponentRef<typeof View> | null>;
  onSaveBookmark: () => void;
  onOpenBookmarks: () => void;
  onOpenHistory: () => void;
  onOpenWatchHistory: () => void;
}

export default function BrowserMenuModal({
  visible, onRequestClose, isDark, blurTarget,
  onSaveBookmark, onOpenBookmarks, onOpenHistory, onOpenWatchHistory,
}: BrowserMenuModalProps) {
  const colors = browserChromeColors[isDark ? 'dark' : 'light'];
  const type = useSharedTypography();
  const items = [
    { label: '添加书签', onPress: onSaveBookmark },
    { label: '浏览历史', onPress: onOpenHistory },
    { label: '书签', onPress: onOpenBookmarks },
    { label: '观看历史', onPress: onOpenWatchHistory },
  ];
  return (
    <BrowserFloatingPanel {...{ visible, blurTarget }} dark={isDark} kind="more" onClose={onRequestClose}>
      <View style={styles.inner}>
        {items.map(({ label, onPress }, index) => (
          <Pressable key={label} style={styles.row} onPress={onPress} accessibilityRole="button">
            <Text style={[browserChromeType.menuItem, type('500'), styles.label, {
              color: index === 0 ? colors.accent : colors.primaryText,
            }]}>
              {label}
            </Text>
            {index > 0 && <SemanticIcon name="chevronRight" size={12} color={colors.secondaryText} />}
            {index < items.length - 1 && <View style={[styles.divider, { backgroundColor: colors.menuDivider }]} />}
          </Pressable>
        ))}
      </View>
    </BrowserFloatingPanel>
  );
}

const styles = StyleSheet.create({
  inner: { flex: 1, paddingHorizontal: 18 },
  row: { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  label: { lineHeight: 19 },
  divider: { height: 1, position: 'absolute', left: 0, right: 0, bottom: 0 },
});
