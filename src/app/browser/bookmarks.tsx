// --- START OF FILE src/app/browser/bookmarks.tsx ---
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
  BrowserRecordRow,
} from '../../components/browser/BrowserRecordList';
import { browserChromeColors } from '../../components/browser/browserDesign';
import { haptic } from '../../constants/haptics';
import { ellipsisMiddle, isSafeUrl } from '../../constants/browser';

// params: 无
// 影院书签独立页：点击回浏览器加载 / 删除书签
//
// 📝 展示规则（与历史记录页保持一致，不做任何自定义命名）：
//    · 主行：网页自带标题（title）
//    · 副行：缩小版网址
//    · 无标题时：主行留空，只显示缩小版网址，整体垂直居中、左对齐
export default function BrowserBookmarks() {
  const { isDark } = useAppTheme();
  const colors = browserChromeColors[isDark ? 'dark' : 'light'];
  const { user, authEpoch } = useAuth()!; // Browser routes are mounted inside AuthProvider.
  // 🆔 B1-C：按账号隔离读取书签
  // 🛡️ 14-03：传入 authEpoch，使旧会话（A→B→A）的迟到回调失效。
  const { bookmarksList, removeBookmark } = useBrowserHistory(user?.id ?? null, authEpoch);
  const { setPendingUrl } = useBrowserSession();

  // 🔗 点击书签：把 URL 交给已有浏览器实例，然后回退（不再新建第二个浏览器）
  const handleLoad = useCallback((url: string) => {
    if (!isSafeUrl(url)) {
      Alert.alert('链接不安全', '该收藏链接不是 HTTPS 安全地址，已阻止加载。');
      return;
    }
    haptic.light();
    setPendingUrl(url);
    router.back();
  }, [setPendingUrl]);

  const handleDelete = useCallback(
    async (url: string) => {
      haptic.heavy();
      await removeBookmark(url);
    },
    [removeBookmark]
  );


  return (
    <BrowserPageFrame dark={isDark} title="书签" onBack={() => router.back()}>
      <BrowserRecordList
        colors={colors}
        sections={bookmarksList.length ? [{ title: '全部书签', data: bookmarksList }] : []}
        keyExtractor={(item) => item.url}
        empty={<EmptyState iconView={<SemanticIcon name="bookmark" size={48} color={colors.secondaryText} />} title="暂无收藏" subtitle="在浏览器菜单中收藏喜欢的网址" />}
        renderRow={(item) => (
          <BrowserRecordRow
            colors={colors}
            title={item.title}
            subtitle={ellipsisMiddle(item.url, 30, 14)}
            onPress={() => handleLoad(item.url)}
            onDelete={() => handleDelete(item.url)}
          />
        )}
      />
    </BrowserPageFrame>
  );
}
