import { StyleSheet, View, useWindowDimensions } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';
import { StatusBar } from 'expo-status-bar';
import CinemaInviteFriends from '../components/cinema/CinemaInviteFriends';
import { profileColors } from '../components/profile/profileDesign';
import { getDeviceLayout } from '../components/ui/adaptiveLayout';
import { useAppTheme } from '../context/ThemeContext';
import type { InviteFriendParams } from '../types/navigation';

export default function InviteFriendScreen() {
  const { isDark } = useAppTheme();
  const palette = isDark ? profileColors.dark : profileColors.light;
  const router = useRouter();
  const { roomId } = useLocalSearchParams<Partial<InviteFriendParams>>();
  const { width, height } = useWindowDimensions();
  const isTablet = getDeviceLayout(width, height) !== 'compact';

  return (
    <SafeAreaView style={[styles.root, { backgroundColor: palette.pageBg }]}>
      <StatusBar style={isDark ? 'light' : 'dark'} />
      <View style={[styles.inner, isTablet && styles.tabletInner]}>
        <CinemaInviteFriends roomId={roomId} dark={isDark} onClose={() => router.back()} />
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  inner: { flex: 1, width: '100%' },
  tabletInner: { maxWidth: 680, alignSelf: 'center' },
});
