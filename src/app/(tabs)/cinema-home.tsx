import { useCallback, useContext } from 'react';
import { Alert, Platform, StyleSheet, View } from 'react-native';
import { router, useFocusEffect } from 'expo-router';
import * as Device from 'expo-device';
import CinemaHomeView from '../../components/cinema/CinemaHomeView';
import { CinemaHomeBlurContext } from '../../components/cinema/CinemaHomeBlurContext';
import { claimCinemaOrientation } from '../../components/cinema/cinemaOrientation';
import { prepareCinemaHomeResume, selectCinemaHomeHistory } from '../../components/cinema/cinemaHomeHistory';
import { haptic } from '../../constants/haptics';
import { useBrowserSession } from '../../context/BrowserSessionContext';
import { useAppTheme } from '../../context/ThemeContext';
import { useAuth } from '../../hooks/useAuth';
import { useOwnerKey } from '../../hooks/useOwnerKey';
import { useWatchHistory } from '../../hooks/browser/useWatchHistory';
import { useOfflineDownloads } from '../../hooks/cinema/useOfflineDownloads';
import type { WatchRecord } from '../../hooks/browser/watchHistoryLogic';
import { useCinemaRecordMedia } from '../../services/cinema/webPosterResolver';

function CinemaHomeContent({ userId, authEpoch }: { userId: string | null; authEpoch: number }) {
  const { isDark } = useAppTheme();
  const { watchList, loadStatus } = useWatchHistory(userId, authEpoch, { reportLoadStatus: true });
  const { activeCount, completedCount } = useOfflineDownloads(userId);
  const { setPendingResume, setPendingUrl } = useBrowserSession();
  const { featured, recent } = selectCinemaHomeHistory(watchList);
  const { posters, titles, retryRecordPoster } = useCinemaRecordMedia([featured, ...recent]);

  const handleResume = (record: WatchRecord) => {
    if (!userId) return;
    const handoff = prepareCinemaHomeResume(record);
    if (!handoff.ok) {
      Alert.alert('无法续播', handoff.message);
      return;
    }
    haptic.light();
    setPendingResume(handoff.task);
    setPendingUrl(handoff.task.pageUrl);
    router.push('/browser');
  };

  return (
    <CinemaHomeView
      dark={isDark}
      status={loadStatus}
      featured={featured}
      recent={recent}
      posters={posters}
      titles={titles}
      onPosterError={retryRecordPoster}
      activeDownloadCount={activeCount}
      offlineCount={completedCount}
      onResume={handleResume}
      onBrowser={() => {
        haptic.light();
        router.push('/browser');
      }}
      onRoom={() => {
        haptic.light();
        router.push('/cinema');
      }}
      onHistory={() => {
        haptic.light();
        router.push({ pathname: '/browser/watch-history', params: { origin: 'cinema-home' } });
      }}
      onDownloads={() => {
        haptic.light();
        router.push('/cinema-downloads');
      }}
    />
  );
}

export default function CinemaHomeScreen() {
  const { user, authEpoch } = useAuth()!;
  const { ownerKey } = useOwnerKey();
  const blurTarget = useContext(CinemaHomeBlurContext);

  useFocusEffect(useCallback(() => {
    const tablet = Platform.OS === 'ios' ? Platform.isPad : Device.deviceType === Device.DeviceType.TABLET;
    if (Platform.OS === 'web' || !tablet) return;
    return claimCinemaOrientation('adaptive');
  }, []));

  return (
    <View ref={blurTarget ?? undefined} style={styles.root}>
      <CinemaHomeContent key={ownerKey} userId={user?.id ?? null} authEpoch={authEpoch} />
    </View>
  );
}

const styles = StyleSheet.create({ root: { flex: 1 } });
