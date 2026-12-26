import React, { type ComponentRef, type ReactNode, type RefObject } from 'react';
import type { View } from 'react-native';
import FullscreenPanel from './FullscreenPanel';

export interface FullscreenInviteOverlayProps {
  visible: boolean;
  blurTarget?: RefObject<ComponentRef<typeof View> | null>;
  onClose: () => void;
  children: ReactNode;
}

/**
 * 全屏邀请好友浮层（Figma `105:802` / `111:1319`）。
 */
export default function FullscreenInviteOverlay({
  visible,
  blurTarget,
  onClose,
  children,
}: FullscreenInviteOverlayProps) {
  return (
    <FullscreenPanel
      kind="invite"
      visible={visible}
      blurTarget={blurTarget}
      onClose={onClose}
      closeLabel="关闭邀请好友"
    >
      {children}
    </FullscreenPanel>
  );
}
