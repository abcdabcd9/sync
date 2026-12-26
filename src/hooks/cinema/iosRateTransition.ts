/** iOS-only rate coordinator. Never change buffer or pitch policy during a
 * speed change. A paused assignment must not unexpectedly start playback. */
interface RatePlayer { playing: boolean; playbackRate: number }
type Entry = { pending?: number; until: number; writing: boolean };
const entries = new WeakMap<RatePlayer, Entry>();
function entry(player: RatePlayer): Entry {
  let value = entries.get(player);
  if (!value) { value = { until: 0, writing: false }; entries.set(player, value); }
  return value;
}
export function isIOSRateTransitionActive(player: RatePlayer): boolean {
  return (entries.get(player)?.until ?? 0) > Date.now();
}
export function requestedIOSRate(player: RatePlayer): number {
  return entries.get(player)?.pending ?? player.playbackRate;
}
export function cancelIOSRateTransition(player: RatePlayer, discardPending = false) {
  const state = entries.get(player);
  if (!state) return;
  state.until = 0;
  if (discardPending) state.pending = undefined;
}
export function requestIOSRate(player: RatePlayer, rate: number, confirmedPlaying = false) {
  if (!Number.isFinite(rate) || rate <= 0) return;
  const state = entry(player);
  if (state.writing) { state.pending = rate; return; }
  if (player.playbackRate === rate) { state.pending = undefined; return; }
  if (!confirmedPlaying && !player.playing && !isIOSRateTransitionActive(player)) {
    state.pending = rate; return;
  }
  state.pending = undefined;
  // Allow the existing sync polling to distinguish a brief waiting event from
  // an explicit pause. Do not schedule any subsequent native write.
  state.until = Date.now() + 400;
  state.writing = true;
  try { player.playbackRate = rate; }
  catch (error) { cancelIOSRateTransition(player); throw error; }
  finally { state.writing = false; }
}
export function flushIOSRate(player: RatePlayer, confirmedPlaying = false) {
  const state = entries.get(player);
  if (!state || state.writing) return;
  const rate = state.pending;
  if (rate !== undefined && (confirmedPlaying || player.playing)) requestIOSRate(player, rate, true);
}
