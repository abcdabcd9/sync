import type { ReactNode } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useAppTheme } from '../../context/ThemeContext';

// 空状态：图标 + 标题 + 副标题 + 可选按钮
interface EmptyStateProps {
  icon?: ReactNode;
  /** Semantic icons render outside Text; other existing consumers are unchanged. */
  iconView?: ReactNode;
  title: ReactNode;
  subtitle?: ReactNode;
  action?: ReactNode;
}

export default function EmptyState({ icon = '📭', iconView, title, subtitle, action }: EmptyStateProps) {
  const { colors } = useAppTheme();
  return (
    <View style={styles.wrap}>
      {iconView ? <View style={styles.iconView}>{iconView}</View> : <Text style={styles.icon}>{icon}</Text>}
      <Text style={[styles.title, { color: colors.textPrimary }]}>{title}</Text>
      {subtitle ? (
        <Text style={[styles.subtitle, { color: colors.textSecondary }]}>
          {subtitle}
        </Text>
      ) : null}
      {action ? <View style={styles.action}>{action}</View> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 40,
    paddingVertical: 60,
  },
  icon: { fontSize: 48, marginBottom: 16 },
  iconView: { marginBottom: 16, alignItems: 'center', justifyContent: 'center' },
  title: { fontSize: 17, fontWeight: '600', textAlign: 'center' },
  subtitle: {
    fontSize: 14,
    textAlign: 'center',
    marginTop: 8,
    lineHeight: 20,
  },
  action: { marginTop: 24 },
});
