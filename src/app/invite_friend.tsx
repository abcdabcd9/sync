import { useLocalSearchParams, useRouter } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';
import CinemaInviteFriends from '../components/cinema/CinemaInviteFriends';
import { useAppTheme } from '../context/ThemeContext';
import type { InviteFriendParams } from '../types/navigation';

export default function InviteFriendScreen() {
  const { colors, isDark } = useAppTheme();
  const router = useRouter();
  const { roomId } = useLocalSearchParams<Partial<InviteFriendParams>>();

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: colors.background }}>
      <CinemaInviteFriends roomId={roomId} dark={isDark} onClose={() => router.back()} />
    </SafeAreaView>
  );
}
