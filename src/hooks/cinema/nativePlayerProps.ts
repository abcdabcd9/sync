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
// --- END OF FILE src/hooks/cinema/nativePlayerProps.ts ---
