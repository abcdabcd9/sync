// --- START OF FILE src/hooks/cinema/nativePlayerProps.ts ---
// expo-video 原生 VideoPlayer 实例的可变属性写入辅助（隔离原生命令式属性写操作，便于 React Compiler 优化上层组件）

import type { ScrubbingModeOptions, VideoPlayer } from 'expo-video';

export function setPlayerCurrentTime(player: VideoPlayer, seconds: number): void {
  player.currentTime = seconds;
}

export function setPlayerVolume(player: VideoPlayer, volume: number): void {
  player.volume = volume;
}

export function setPlayerScrubbingMode(player: VideoPlayer, options: ScrubbingModeOptions): void {
  player.scrubbingModeOptions = options;
}

export function configurePreviewPlayer(player: VideoPlayer): void {
  player.muted = true;
  player.volume = 0;
  player.loop = false;
  player.allowsExternalPlayback = false;
  player.audioMixingMode = 'mixWithOthers';
  // 小方框预览仅需低清缩略帧（320×180），绝不抢占主播放器 1080p 高清 HLS 带宽
  player.maxResolution = { width: 320, height: 180 };
  player.seekTolerance = { toleranceBefore: 2, toleranceAfter: 2 };
  player.bufferOptions = {
    preferredForwardBufferDuration: 1,
    waitsToMinimizeStalling: false,
    minBufferForPlayback: 0.5,
  };
  player.scrubbingModeOptions = {
    scrubbingModeEnabled: true,
    increaseCodecOperatingRate: true,
    enableDynamicScheduling: true,
    useDecodeOnlyFlag: true,
    allowSkippingMediaCodecFlush: true,
  };
  player.pause();
}
// --- END OF FILE src/hooks/cinema/nativePlayerProps.ts ---
