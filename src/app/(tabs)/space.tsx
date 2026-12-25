import React from 'react';
import { ScrollView, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { StatusBar } from 'expo-status-bar';

import { useAppTheme } from '../../context/ThemeContext';
import PrivateSpaceCard from '../../components/space/PrivateSpaceCard';
import MomentsCard from '../../components/space/MomentsCard';
import CinemaCard from '../../components/space/CinemaCard';
import BrowserCard from '../../components/space/BrowserCard';
import { getDeviceLayout } from '../../components/ui/adaptiveLayout';
import { useSharedTypography } from '../../components/ui/sharedTypography';
import { profileColors, profileType } from '../../components/profile/profileDesign';

// 空间页：4 个入口卡（/private、/moments、/cinema、/browser）
export default function SpaceScreen() {
  const { isDark } = useAppTheme();
  const palette = isDark ? profileColors.dark : profileColors.light;
  const font = useSharedTypography();
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const layout = getDeviceLayout(width, height);
  const tablet = layout !== 'compact';

  return (
    <View style={[styles.container, { backgroundColor: palette.pageBg }]}>
      <StatusBar style={isDark ? 'light' : 'dark'} />
      <ScrollView
        contentContainerStyle={{
          paddingTop: Math.max(insets.top + (tablet ? 68 : 16), 24),
          paddingBottom: Math.max(insets.bottom + 120, 140),
        }}
        showsVerticalScrollIndicator={false}
      >
        <View style={[styles.wrapper, tablet && styles.wrapperTablet]}>
          <View style={styles.header}>
            <Text style={[profileType.subPageTitle, font('700'), { color: palette.primaryText }]}>
              空间
            </Text>
            <Text
              style={[
                profileType.body,
                font('400'),
                styles.subtitle,
                { color: palette.secondaryText },
              ]}
            >
              私密记录、好友分享、同步观影与内置浏览器
            </Text>
          </View>

          <PrivateSpaceCard />
          <MomentsCard />
          <CinemaCard />
          <BrowserCard />
        </View>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  wrapper: { width: '100%' },
  wrapperTablet: { maxWidth: 680, alignSelf: 'center' },
  header: { paddingHorizontal: 20, paddingBottom: 16 },
  subtitle: { marginTop: 6 },
});
