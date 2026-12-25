// --- START OF FILE src/app/(tabs)/_layout.tsx ---
import React, { type ComponentProps, useRef, type ComponentRef } from 'react';
import type { View } from 'react-native';
import { Tabs } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import CustomTabBar from '../../components/CustomTabBar';
import { CinemaHomeBlurContext } from '../../components/cinema/CinemaHomeBlurContext';
import { useAppTheme } from '../../context/ThemeContext';

type ExpoTabBarProps = Parameters<NonNullable<ComponentProps<typeof Tabs>['tabBar']>>[0];

const renderTabBar = (props: ExpoTabBarProps) => <CustomTabBar {...props} />;

const TAB_SCREEN_OPTIONS = { headerShown: false } as const;

export default function TabsLayout() {
  const blurTarget = useRef<ComponentRef<typeof View> | null>(null);
  const { isDark } = useAppTheme();
  return (
    <CinemaHomeBlurContext.Provider value={blurTarget}>
      <StatusBar style={isDark ? 'light' : 'dark'} />
      <Tabs tabBar={renderTabBar} screenOptions={TAB_SCREEN_OPTIONS}>
        <Tabs.Screen name="index" options={{ title: '首页' }} />
        <Tabs.Screen name="cinema-home" options={{ title: '影院' }} />
        <Tabs.Screen name="chat" options={{ title: '聊天' }} />
        <Tabs.Screen name="profile" options={{ title: '我的' }} />
        <Tabs.Screen name="space" options={{ title: '空间', href: null }} />
      </Tabs>
    </CinemaHomeBlurContext.Provider>
  );
}
// --- END OF FILE src/app/(tabs)/_layout.tsx ---