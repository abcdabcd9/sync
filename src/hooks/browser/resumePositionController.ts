/**
 * Resume a previously saved position on an already selected, authorized video.
 * Source ownership and replacement completion are provided by the caller.
 * A seek is not acknowledged synchronously. Read the native clock on separate
 * turns, allow normal forward playback, and stop on cancellation/source change.
 * This controller never starts/pauses playback, never changes media sources.
 */
import type { VideoPlayer } from 'expo-video';

type ResumeClockHandle = ReturnType<typeof setTimeout>;
interface ResumePositionOptions {
  player: Pick<VideoPlayer, 'status' | 'duration' | 'currentTime' | 'playbackRate'>;
  targetSeconds: number;
  isCurrent: () => boolean;
  shouldCancel?: () => boolean;
  deadline?: number;
  onApplied?: () => void;
  onAborted?: () => void;
  now?: () => number;
  schedule?: (callback: () => void, delay: number) => ResumeClockHandle;
  unschedule?: (handle: ResumeClockHandle) => void;
}

export function startResumePosition(options: ResumePositionOptions): () => void;
export function startResumePosition({
  player,
  targetSeconds,
  isCurrent,
  shouldCancel = () => false,
  deadline,
  onApplied,
  onAborted,
  now = Date.now,
  schedule = setTimeout,
  unschedule = clearTimeout,
}: Partial<ResumePositionOptions> = {}) {
  const target = Number(targetSeconds);
  const stopAt = Number.isFinite(deadline) ? deadline! : now() + 45000;
  const interval = 250;
  // HLS 常见关键帧间隔 4~6 秒：放宽前向关键帧容差至 5 秒，避免准确落在前一个关键帧时被误判失败而二次重拖
  const tolerance = target > 0 ? 5 : 2;
  const settleMs = 1500;
  const stableMs = 750;
  const retryAfterMs = 2500;
  const maxAttempts = 2;
  let timer: ResumeClockHandle | null = null;
  let stopped = false;
  let attempts = 0;
  let issuedAt: number | null = null;
  let readyAfterSeekAt: number | null = null;
  let stableSince: number | null = null;
  let lastPosition: number | null = null;

  function stop() {
    stopped = true;
    if (timer !== null) unschedule(timer);
    timer = null;
  }
  function finish(callback?: () => void) {
    if (stopped) return;
    stop();
    if (isCurrent!()) callback?.();
  }
  function later() {
    if (!stopped) timer = schedule(tick, interval);
  }
  function tick() {
    timer = null;
    if (stopped) return;
    if (!isCurrent!()) { stop(); return; }
    if (shouldCancel() || now() >= stopAt || !Number.isFinite(target) || target < 0) {
      finish(onAborted);
      return;
    }
    let status, duration, position, rate;
    try {
      status = player!.status;
      duration = Number(player!.duration);
      position = Number(player!.currentTime);
      rate = Number(player!.playbackRate) || 1;
    } catch {
      finish(onAborted);
      return;
    }
    if (status === 'error') {
      finish(onAborted);
      return;
    }
    if (status !== 'readyToPlay' || !Number.isFinite(duration) || duration <= 0) {
      // 网络加载/缓冲期间不累计重试计时，避免正常 HLS 寻址缓冲被 2.5s 强制打断重拖
      readyAfterSeekAt = null;
      stableSince = null;
      lastPosition = null;
      later();
      return;
    }
    if (target >= duration - 1 && target !== 0) {
      finish(onAborted);
      return;
    }

    const t = now();
    if (issuedAt !== null) {
      if (readyAfterSeekAt === null) readyAfterSeekAt = t;
      const elapsed = t - issuedAt;
      const readyElapsed = t - readyAfterSeekAt;
      // The player can advance while the check is pending, but a reset to the
      // beginning or a large unrelated jump must not confirm the saved point.
      const within = Number.isFinite(position) &&
        position >= Math.max(0, target - tolerance) &&
        position <= target + tolerance + elapsed / 1000 * Math.min(4, Math.max(1, rate));
      const nonRegressing = lastPosition === null || position >= lastPosition - 0.75;
      if (within && nonRegressing) {
        if (stableSince === null) stableSince = t;
        lastPosition = position;
        if (elapsed >= settleMs && t - stableSince >= stableMs) {
          finish(onApplied);
          return;
        }
        later();
        return;
      }
      stableSince = null;
      lastPosition = null;
      if (readyElapsed < retryAfterMs) { later(); return; }
      if (attempts >= maxAttempts) { finish(onAborted); return; }
    }

    // 若播放器已通过 initialSeek 定位到目标关键帧附近，跳过多余的二次 seek
    const alreadyTolerance = target > 0 ? 4 : 0.5;
    const alreadyThere = attempts === 0 && Number.isFinite(position) &&
      Math.abs(position - target) <= alreadyTolerance;
    attempts += 1;
    issuedAt = t;
    readyAfterSeekAt = null;
    try {
      if (!alreadyThere) player!.currentTime = target;
    } catch {
      // The native clock will decide whether this attempt actually took effect.
    }
    // Never read back here: the setter can report a provisional position.
    later();
  }
  // Defer the first check so React commits and the native player can settle.
  later();
  return stop;
}
