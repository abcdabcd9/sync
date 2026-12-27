import React, { type ComponentRef, type RefObject } from 'react';
import { Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { useSharedTypography } from '../ui/sharedTypography';
import FullscreenPanel from './FullscreenPanel';

const SPEED_OPTIONS = [0.5, 0.75, 1.0, 1.25, 1.5, 2.0] as const;

export interface FullscreenSpeedPopoverProps {
  visible: boolean;
  currentRate: number;
  blurTarget?: RefObject<ComponentRef<typeof View> | null>;
  onSelectRate: (rate: number) => void;
  onClose: () => void;
}

function formatRate(rate: number): string {
  return Number.isInteger(rate) ? `${rate.toFixed(1)}×` : `${rate}×`;
}

/**
 * 全屏播放倍速浮层（Figma `105:509` / `111:1035`）。
 */
export default function FullscreenSpeedPopover({
  visible,
  currentRate,
  blurTarget,
  onSelectRate,
  onClose,
}: FullscreenSpeedPopoverProps) {
  const type = useSharedTypography();

  return (
    <FullscreenPanel
      kind="speed"
      visible={visible}
      blurTarget={blurTarget}
      onClose={onClose}
      closeLabel="关闭倍速菜单"
      contentStyle={styles.panel}
    >
      <Text style={[styles.title, type('700')]}>播放倍速</Text>
      <View style={styles.list}>
        {SPEED_OPTIONS.map((rate) => {
          const active = Math.abs(currentRate - rate) < 0.01;
          return (
            <Pressable
              key={rate}
              onPress={() => onSelectRate(rate)}
              accessibilityRole="button"
              accessibilityState={{ selected: active }}
              accessibilityLabel={`${formatRate(rate)}${active ? '，当前' : ''}`}
              style={({ pressed }) => [
                styles.row,
                active && styles.rowActive,
                pressed && styles.pressed,
              ]}
            >
              <Text style={[styles.rateText, type(active ? '600' : '400')]}>
                {formatRate(rate)}
              </Text>
              {active && <Text style={[styles.currentTag, type('500')]}>当前</Text>}
            </Pressable>
          );
        })}
      </View>
    </FullscreenPanel>
  );
}

const styles = StyleSheet.create({
  panel: {
    paddingHorizontal: 10,
    paddingVertical: 12,
  },
  title: {
    color: '#f5f5f7',
    fontSize: 16,
    lineHeight: 21,
    paddingHorizontal: 8,
    marginBottom: 8,
  },
  list: {
    flex: 1,
    justifyContent: 'space-between',
  },
  row: {
    height: 31,
    borderRadius: 10,
    paddingHorizontal: 10,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  rowActive: {
    backgroundColor: 'rgba(255,255,255,0.2)',
  },
  rateText: {
    color: '#f5f5f7',
    fontSize: 14,
    lineHeight: 18,
  },
  currentTag: {
    color: '#d1d1d6',
    fontSize: 11,
    lineHeight: 15,
  },
  pressed: Platform.OS === 'ios' ? { opacity: 0.7 } : {},
});
