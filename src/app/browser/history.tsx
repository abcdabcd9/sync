// --- START OF FILE src/app/browser/history.tsx ---
import { useCallback } from 'react';
import { Alert } from 'react-native';
import { router } from 'expo-router';
import { useAppTheme } from '../../context/ThemeContext';
import { useBrowserSession } from '../../context/BrowserSessionContext';
import { useAuth } from '../../hooks/useAuth';
import { useBrowserHistory } from '../../hooks/browser/useBrowserHistory';
import EmptyState from '../../components/ui/EmptyState';
import SemanticIcon from '../../components/ui/SemanticIcon';
import BrowserPageFrame from '../../components/browser/BrowserPageFrame';
import BrowserRecordList, {
  BrowserRecordRow, groupBrowserRecordsByDate,
} from '../../components/browser/BrowserRecordList';
import { browserChromeColors } from '../../components/browser/browserDesign';
import { haptic } from '../../constants/haptics';
import { ellipsisMiddle, formatHistoryTime, isSafeUrl } from '../../constants/browser';

// params: 无
// 浏览历史独立页：点击回浏览器加载 / 单条删除 / 一键清空
export default function BrowserHistory() {
  const { isDark } = useAppTheme();
  const colors = browserChromeColors[isDark ? 'dark' : 'light'];
  const { user, authEpoch } = useAuth()!; // Browser routes are mounted inside AuthProvider.
  // 🆔 B1-C：按账号隔离读取历史
  // 🛡️ 14-03：传入 authEpoch，使旧会话（A→B→A）的迟到回调失效。
  const { historyList, deleteHistory, clearHistory } = useBrowserHistory(user?.id ?? null, authEpoch);
  const { setPendingUrl } = useBrowserSession();

  // 🔗 点击历史：把 URL 交给已有浏览器实例，然后回退（不再新建第二个浏览器）
  const handleLoad = useCallback((url: string) => {
    if (!isSafeUrl(url)) {
      Alert.alert('链接不安全', '该历史链接不是 HTTPS 安全地址，已阻止加载。');
      return;
    }
    haptic.light();
    setPendingUrl(url);
    router.back();
  }, [setPendingUrl]);

  const handleDelete = useCallback(
    (id: string) => {
      haptic.light();
      deleteHistory(id);
    },
    [deleteHistory]
  );

  const handleClear = useCallback(() => {
    haptic.medium();
    Alert.alert('清空历史记录', '确定要删除全部浏览历史吗？此操作不可恢复。', [
      { text: '取消', style: 'cancel' },
      { text: '清空', style: 'destructive', onPress: () => clearHistory() },
    ]);
  }, [clearHistory]);


  return (
    <BrowserPageFrame
      dark={isDark}
      title="浏览历史"
      onBack={() => router.back()}
      onClear={handleClear}
      clearDisabled={historyList.length === 0}
    >
      <BrowserRecordList
        colors={colors}
        sections={groupBrowserRecordsByDate(historyList, (item) => item.timestamp)}
        keyExtractor={(item) => item.id}
        empty={<EmptyState iconView={<SemanticIcon name="history" size={48} color={colors.secondaryText} />} title="暂无浏览历史" subtitle="浏览网页后会自动记录在这里" />}
        renderRow={(item) => (
          <BrowserRecordRow
            colors={colors}
            title={item.title}
            subtitle={ellipsisMiddle(item.url, 28, 14)}
            detail={formatHistoryTime(item.timestamp)}
            onPress={() => handleLoad(item.url)}
            onDelete={() => handleDelete(item.id)}
          />
        )}
      />
    </BrowserPageFrame>
  );
}
