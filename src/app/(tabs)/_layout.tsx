// --- START OF FILE src/app/(tabs)/_layout.tsx ---
import React, { useRef, type ComponentRef } from 'react';
import type { View } from 'react-native';
import { Tabs } from 'expo-router';
import CustomTabBar from '../../components/CustomTabBar';
import { CinemaHomeBlurContext } from '../../components/cinema/CinemaHomeBlurContext';

export default function TabsLayout() {
  const blurTarget = useRef<ComponentRef<typeof View> | null>(null);
  return (
    <CinemaHomeBlurContext.Provider value={blurTarget}>
      <Tabs tabBar={(props) => <CustomTabBar {...props} />} screenOptions={{ headerShown: false }}>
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